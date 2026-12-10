# Architecture

Status: accepted. The reasons behind the main choices are in the [ADRs](adr/README.md).

Wardline serves groups of clinics. Staff book appointments, keep patient records, send
orders and bill for visits. Patients use a separate portal. Two things shape the design
more than anything else:

- **Who may see what.** Most rules depend on the person's role, the clinic, and the part of
  the record they are asking for. Every look at a patient record leaves a trace.
- **Work that crosses domains.** Completing one visit touches records, billing, a partner
  system, notifications and the audit log.

Wardline is record-keeping and workflow software. It stores what clinicians write and what
partners send back. It never checks a dose, interprets a result or suggests a diagnosis.

## System overview

```mermaid
flowchart LR
  staff([Clinic staff]) --> staffweb[staff-web<br/>React + Vite]
  patient([Patients]) --> portalweb[portal-web<br/>React + Vite]
  internal([Internal services]) --> api
  staffweb --> api[api<br/>NestJS]
  portalweb --> api
  api --> pg[(PostgreSQL)]
  api --> redis[(Redis)]
  worker[worker<br/>NestJS + BullMQ] --> pg
  worker --> redis
  worker --> partners[mock-partners<br/>pharmacy, lab, clearinghouse,<br/>email and SMS]
  partners -- signed webhooks --> api
  api --> files[(File volume)]
```

| App | Does | Does not |
| --- | --- | --- |
| `apps/api` | Serves HTTP, checks permissions, runs transactions, receives webhooks | Call partners or send messages during a request |
| `apps/api`, as the worker | Relays events, runs jobs, calls partners, builds report tables | Serve users |
| `apps/staff-web` | Screens for clinic staff and admins | Decide permissions; it only hides what the API would refuse |
| `apps/portal-web` | Screens for patients | Ship any staff code to patients |
| `apps/mock-partners` | Pretends to be the pharmacy, the lab, the clearinghouse and the email and SMS providers | Share code or a database with the API |

## Repository layout

```text
apps/
  api/           The API and the worker: one codebase, two entry points
  staff-web/  portal-web/  mock-partners/
packages/
  db/           Prisma schema, migrations, tenant-scoped client, seed
  permissions/  The policy table and field groups
  contracts/    Request and response schemas shared by the API and the web apps
  config/       The environment, checked once at start-up
  events/       Event names and payload types
  time/         Clinic time zones, slots and local dates
  money/        Integer cents
  ui/           Shared React components
  testing/      Factories, test database, signed-in test clients
e2e/            Playwright
docs/
```

The API and the worker are one [modular monolith](adr/0001-modular-monolith.md). Each domain
in the [domain map](domain-map.md) is one Nest module under `apps/api/src/modules`. A module
exports a service, and other modules may import only that. An ESLint rule enforces it.

## Life of a request

```mermaid
sequenceDiagram
  participant W as staff-web
  participant A as API guards
  participant S as Domain service
  participant D as PostgreSQL
  W->>A: GET /api/v1/patients/:id (session cookie)
  A->>D: Load session, account and clinic roles
  A->>A: Rate limit, then permission for the route
  A->>S: Call with TenantContext
  S->>D: Read, scoped to the clinic group
  S->>S: Check clinic, consent and break-glass
  S->>D: Insert audit event
  S->>S: Keep only the field groups the role may read
  S-->>W: Record, plus the names of withheld groups
```

1. **Authenticate.** A guard turns the session cookie into a `TenantContext`: account, clinic
   group, clinic roles, session and request ID. Routes require a session unless they are
   marked public. An internal service sends a key instead, as `Authorization: Bearer wl_...`,
   and becomes a `TenantContext` for its service client.
2. **Rate limit.** Counters live in Redis: per account, per service client, and per address
   for callers nobody has recognised. A request that is refused in step 1 or 3 is counted too.
   See [rate limits](#rate-limits).
3. **Authorise the route.** Each route declares one permission, such as `patient:read`. A
   route without a declaration fails a test and is refused at run time.
4. **Authorise the row.** The service checks that the row belongs to a clinic the person
   works at, or that a break-glass grant covers it.
5. **Audit.** The read is recorded before the response leaves. If the audit insert fails, the
   request fails.
6. **Filter fields.** The response keeps only permitted field groups and lists the others in
   `withheld`, so the screen can say that something is hidden.

The full rules are in the [permissions matrix](permissions-matrix.md).

## The session in the staff web

- The app asks `GET /session` when it opens and keeps the answer. Screens read it with
  `useSession()`. Someone who is not signed in is sent to `/sign-in`, and comes back to the
  page they asked for.
- What is loaded for a person is kept in a query cache of their own (`PersonCache` in
  `packages/ui`). When the account changes or goes away, however the app finds out, the screens
  start again with an empty cache: a request answered `not-signed-in`, the session check when
  the tab gets the focus back, sign-out, or a sign-in as somebody else in another tab. An answer
  that arrives late lands in the old cache, which nothing reads.
- Signing in again as the same person returns to the page they were on. Anybody else starts on
  the first page. Sign-out clears the screen once the API has ended the session.
- Each link in the navigation names the permission its screen needs, and is hidden from people
  whose `permissions` lack it. This is for tidiness. The API refuses what it has to refuse.
- The chosen clinic is where lists and new records start. It is a filter, kept per person in
  the browser, and the API checks the clinic of every request.

## Tenancy

The tenant is the **clinic group**. Every table carries `clinic_group_id`, apart from
`clinic_groups` itself and a few platform tables listed in the [data model](data-model.md).
A clinic is a location inside a group, and staff hold roles per clinic.

The scoped Prisma client adds the group to every query. Foreign keys between tenant tables
include the group, so a row cannot point at another group's data even if the code is wrong.
See [ADR 2](adr/0002-tenancy.md).

## Work that crosses domains

Domains react to each other through events. An event is written to `outbox_events` in the
same transaction as the change it describes, then relayed to BullMQ. Delivery is at least
once, so every consumer must be safe to repeat.

```mermaid
sequenceDiagram
  participant P as Physician
  participant R as Records
  participant O as Outbox and queue
  participant B as Billing
  participant C as Clearinghouse
  participant N as Notifications
  P->>R: Complete visit
  R->>R: Close visit, write audit event, store visit.completed
  R-->>P: Done
  O->>B: visit.completed
  B->>B: Create charges and a draft claim, once per visit
  B->>B: Store claim.ready
  O->>C: Submit claim (worker)
  C-->>B: Signed webhook: accepted, rejected or paid
  B->>B: Update claim, store claim.updated
  O->>N: Tell billing staff about rejections
```

The physician waits only for the first step. If billing is down, the visit still closes and
the charges appear when the queue drains.

## Scheduled jobs

A method marked `@Scheduled(name, interval)` runs in the worker, on one worker process at a
time. A slow run delays the next and never overlaps it. A failed run waits for the next one,
and a run that died halfway starts again, so every job must be safe to repeat.

| Job | Every | Does |
| --- | --- | --- |
| `identity.clean-up` | 24 hours | Deletes sessions and reset links that have run out, and clears old sign-in codes. See [Deleting](data-model.md#deleting) |

A job that deletes works in batches of one short statement, and skips rows that a request
has locked. There is no quiet hour across the clinics' time zones, so a job has to be
harmless at any time of day.

## Time

- Moments are stored as `timestamptz` in UTC.
- Each clinic has an IANA time zone. Opening hours and provider availability are stored as
  local wall-clock times, because "Mondays at 9" must survive a clock change.
- Anything a person reads, including reminders, uses the clinic's zone. "The day before"
  means the previous calendar day at the clinic.
- Dates without a time, such as a date of birth, are `date` columns and never pass through a
  JavaScript `Date`.

## Partners

The pharmacy, the lab and the clearinghouse are one small app with several personalities. It
answers after a random delay and can repeat a webhook, send two out of order, or fail.
Webhooks are signed with HMAC-SHA256 over a timestamp, the delivery ID and the raw body. The
API stores each delivery once, answers 202 and processes it in the worker. See
[ADR 6](adr/0006-events-and-partners.md).

## API conventions

- Paths start with `/api/v1`. Breaking changes go to a new version of that route.
- Lists use cursors, not page numbers.
- Errors follow RFC 9457 (`application/problem+json`) with a stable `code`.
- Creating a payment or an appointment needs an `Idempotency-Key` header.
- A row in another clinic group is reported as 404, so its existence is not confirmed.

## Rate limits

Every route is counted, in windows of one minute. Health checks are the exception.

| Caller | Counted by | Requests a minute |
| --- | --- | --- |
| A signed-in person | Account | 300 |
| A service client | Client, whichever key it uses | 600 |
| Anyone else, also a caller who is turned away | Address, or the /64 for IPv6 | 300 |

Some routes have a lower limit of their own, counted on top of the caller's:

| Route | Limit | Why |
| --- | --- | --- |
| Sign-in | 10 a minute per address | Guessing passwords |
| Asking for a reset link | 5 a minute per address | Filling a mailbox |
| Patient search | 30 a minute per caller | Paging through results is a way to list every patient |

A route takes a lower limit with `@Limited(...)`. Answers carry `RateLimit-Limit`,
`RateLimit-Remaining` and `RateLimit-Reset` for the limit that will be reached first. Past a
limit the answer is 429 `too-many-requests` with `Retry-After` in seconds.

**When Redis is down** requests go through uncounted, and the log says so every ten seconds.
A clinic that cannot work is worse than a minute without limits. Two limits do not depend
on Redis: sign-in still locks an account after five failures, and patient search is then
counted in each API process.

## Service clients

An internal service calls the API with a key. A system admin makes the client, in the clinic
group it will read, and picks its permissions from the short list in the
[permissions matrix](permissions-matrix.md#callers-that-are-not-people).

- The key is shown once, in the answer that makes it. The database holds its SHA-256.
- To replace a key, ask for a new one. Both work during the overlap, 24 hours unless told
  otherwise, and then the old one ends by itself.
- One key or the whole client can be revoked at once. A name is never given out again.
- A key that is unknown, revoked or past its end gets the same 401 `invalid-api-key`.
- Audit events name the client in `actor_client_id`, also when a route refuses it, and when
  a key we know has stopped working. A key nobody ever made has no client to name.

## Sensitive data

- Logs carry IDs, never names, dates of birth, contact details, note text or results.
- URLs carry IDs only. Patient searches are `POST` requests, because query strings end up in
  access logs.
- Error responses never repeat submitted values.
- Email and SMS say that something is waiting in the portal. They do not say what.
- Redis jobs carry IDs, and the worker reads the row itself.
- Seeds and tests use generated people, `example.com` addresses and 555-01xx numbers.

## Running it

`docker compose up` starts PostgreSQL 18, Redis 8, every app, a one-off migration job and the
small seed. Ports are chosen to avoid the usual defaults.

| Service | Port |
| --- | --- |
| staff-web | 5180 |
| portal-web | 5181 |
| API | 3180 |
| mock-partners, with everything it "sent" on its front page | 3181 |
| PostgreSQL | 5480 |
| Redis | 6480 |

## Testing

| Level | Tool | Covers |
| --- | --- | --- |
| Unit | Jest | Policy table, slot calculation, money, state machines |
| Integration | Jest, real PostgreSQL and Redis | Services, transactions, concurrency, webhooks |
| Permissions | Jest over HTTP | Each role against the routes, with this repo's matrix as the expected result |
| End to end | Playwright | One main journey per sprint |

CI runs all four on every pull request, and also starts Compose from a clean clone.

## Versions

| Tool | Version | Why not the newest |
| --- | --- | --- |
| Node | 22 LTS | |
| TypeScript | 5.9 | `typescript-eslint` does not accept 7 |
| NestJS | 11 | 12 ships only ES modules, which Jest supports behind an experimental flag |
| Prisma | 7.10 | 8 needs Node 22.18, and its client package is still on 7 |
| React Router | 7 | 8 needs Node 22.22 |
| React, Vite, Jest | 19, 8, 30 | |

## Left out on purpose

Clinical decision support, real code sets such as CPT, real partner connections, proxy
accounts for parents and carers, several currencies in one group, and native apps.
