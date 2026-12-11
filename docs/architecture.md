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
   marked public.
2. **Rate limit.** Counters live in Redis, per account, and per address for sign-in.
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
Each partner signs its webhooks with its own secret: HMAC-SHA256 over a timestamp, the
partner's name, the delivery ID and the raw body. The API stores each delivery once, answers 202 and processes it in the worker. See
[ADR 6](adr/0006-events-and-partners.md).

### The webhook inbox

`POST /api/v1/webhooks/:partner` is public, and the signature is what lets a partner in. The
partner sends `x-timestamp` (seconds), `x-delivery-id` and `x-signature`, the HMAC-SHA256 of
`timestamp.partner.deliveryId.rawBody` in hex, made with that partner's own secret.

| The request | Answer |
| --- | --- |
| The partner in the path did not sign this time, its own name, this delivery ID and these exact bytes | 403 `webhook-signature-invalid` |
| Signed, but the time is more than five minutes away from ours, either way | 403 `webhook-timestamp-out-of-range` |
| Not sent as JSON, or in a charset other than UTF-8 | 415 |
| Not UTF-8, not a JSON object or list, or with a byte order mark | 400 |
| Anything else, including a delivery we already have | 202, with an empty body |

- Each partner has its own secret, `PARTNER_WEBHOOK_SECRET_LAB` and so on, and its name is
  inside the signature. The lab cannot sign for the clearinghouse, and a captured delivery
  cannot be sent again on another partner's path. A name that is not a partner has no secret,
  so it fails like any other bad signature.
- The comparison takes the same time whether or not it matches. While one partner changes
  its key, that partner's `..._PREVIOUS` secret is accepted as well.
- `(partner, delivery_id)` is unique, so a repeat stores nothing, also when two copies arrive
  at the same moment. The delivery ID is inside the signature, so a captured webhook cannot
  come back as a new one.
- The row keeps the body exactly as it was signed. A 202 means that the worker can read it:
  the stored text itself was decoded and parsed before it was kept.
- Nothing is processed during the request.

The worker looks for waiting deliveries every second and hands each to the processor of its
partner. A domain registers one:

```ts
@WebhookProcessor('lab')
export class LabResultWebhooks implements WebhookProcessor<LabResultMessage> {
  /** Check the payload, and find our own row. Reads only. */
  async prepare(message: PartnerMessage): Promise<Prepared<LabResultMessage>> {
    const parsed = labResultMessage.safeParse(message.payload);
    if (!parsed.success) return 'ignore';
    const order = await findOrderByPartnerRef(this.db.unscoped, parsed.data.reference);
    if (!order) return 'later';
    return { clinicGroupId: order.clinicGroupId, data: parsed.data };
  }

  /** The work. `tx` is scoped to that group, and `data` is what `prepare` returned. */
  async process(ctx: TenantContext, tx: Db, message: PartnerMessage, data: LabResultMessage) { ... }
}
```

List the class as a provider of the domain's module, and that is all. The names come from
`apps/api/src/platform/webhooks.ts`. A `PartnerMessage` has our `id`, the `partner`, its
`deliveryId`, `receivedAt` and the parsed `payload`, which is `unknown` until `prepare` has
checked it against a schema. The API and the worker look for processors when they start, and
neither starts if two classes claim one partner or a class lacks a method.

`prepare` gives one of three answers:

| Answer | Meaning | What the inbox does |
| --- | --- | --- |
| `{ clinicGroupId, data }` | It is about this group | Runs `process` there with `data` |
| `'later'` | It refers to nothing we know yet. The answer to a request can overtake our own record of it | Tries again, like after a failure |
| `'ignore'` | It is not for us and never will be: a test ping, a kind of message we do not handle, a body that does not fit the schema | Closes the delivery as `ignored`, with no retry and no error |

Once a day the worker also empties the bodies of old deliveries, in the job
`webhook-inbox.clean-up`: 30 days after a delivery was processed or ignored, and 90 days
after it arrived in any case. The row stays, so a repeat is still recognised. It works in
batches of one short statement and skips rows that the worker has locked.

What the inbox promises, and what it leaves to the processor:

- **Which group.** A partner does not know our clinic groups, and must not choose one. The
  group comes from our own row, found through a reference that we gave the partner, such as
  `partner_ref`. It never comes from an ID in the payload. `prepare` is the one place that
  reads across groups, and it writes nothing.
- **Once.** `process` runs in a transaction that also marks the delivery as processed and
  writes the clinic group on it. Do all database work through `tx`, and a repeat or a second
  worker changes nothing.
- **Retries.** If `prepare` or `process` throws, the work is undone and the delivery is tried
  again after 1, 2, 4 seconds and so on, eight times in all. After that `failed_at` is set
  and the worker leaves the row alone until someone clears it. An attempt is counted before
  the processor runs, so a message that takes the worker down with it also stops after eight.
- **Not order.** Deliveries are handed over oldest first, but partners send them late and out
  of order. An older status must not overwrite a newer one. That is the domain's state machine.
- **Audit.** `ctx` is a system actor named `webhook.<partner>`. Changes to patient data go
  through `AuditService` with it, as everywhere else.
- **Logs.** Bodies hold patient data. The inbox logs the partner, the two IDs and the attempt
  number, and never the body. When a processor throws, the inbox logs the error's type and
  stack without its message, because a message can quote the body. A processor follows the
  same rule in its own log lines: `message.id` and our own row IDs, nothing from `payload`.
- **No processor yet.** Deliveries for a partner without a processor are stored and wait.

`webhook_deliveries` is read by the inbox only. A domain never queries it, although the
scoped client would let it: the table holds every group's messages.

In development, `POST http://localhost:3181/send/lab` with any JSON body makes `mock-partners`
send that body to the API as a signed webhook from the lab.

## API conventions

- Paths start with `/api/v1`. Breaking changes go to a new version of that route.
- Lists use cursors, not page numbers.
- Errors follow RFC 9457 (`application/problem+json`) with a stable `code`.
- Creating a payment or an appointment needs an `Idempotency-Key` header.
- A row in another clinic group is reported as 404, so its existence is not confirmed.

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

CI runs all four on every pull request, and also starts Compose from a clean clone. Every
job runs for every change, also one that touches documents only, and the one required check,
`ci`, passes only when all of them did.

The jobs are arranged for a short wait and check the same things as before. The integration
tests run in two parts side by side, each suite in exactly one part. The check of the
migrations against the schema has a job of its own, so it runs once. In the `compose` job
the images build in the background while the runner installs what the browser tests need.
The images cannot see that: they are built from what `.dockerignore` lets through, and no
service mounts a folder of the checkout.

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
