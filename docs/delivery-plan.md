# Delivery plan

Status: accepted. Pull request counts are estimates.

A foundation comes first, followed by six two-week sprints. Sprint dates are simulated. Pull
request and review timestamps on GitHub are real.

## Team

These engineers are fictional and played by AI agents.

| Engineer | Level | Owns |
| --- | --- | --- |
| Ingrid Solberg | Staff | Platform: shared packages, events, `mock-partners`, CI, Compose |
| Deepa Krishnan | Senior | Records |
| Rafael Monteiro | Senior | Scheduling |
| Oluwaseun Adeyemi | Senior | Billing |
| Amira Nasser | Senior | Privacy and audit, `packages/permissions` |
| Yuki Tanabe | Senior | Identity, clinics, rate limits, API versions |
| Caitlin Byrne | Mid | Staff web shell, `packages/ui` |
| Marcus Feld | Mid | Orders |
| Tomás Herrera | Mid | Patient portal, notifications |
| Lena Brandt | Junior | Reporting |

## How a change gets in

1. Branch from `main` as `feat/WL-123-short-description`, in the engineer's own worktree.
2. Open a small pull request. Commits follow Conventional Commits.
3. The owner of a touched domain reviews it. If the owner wrote it, a neighbour does.
   Migrations, permissions and money also need a senior or staff review.
4. The author answers each comment with a change or a reason.
5. Rebase on `main`, wait for CI, and merge by rebase.

## Schedule

| Stage | Simulated dates | Outcome | PRs |
| --- | --- | --- | --- |
| Foundation | 14 to 25 Sep 2026 | Everything starts, and one request works end to end | ~8 |
| Sprint 1 | 28 Sep to 9 Oct | Staff sign in and register a patient | ~10 |
| Sprint 2 | 12 to 23 Oct | Appointments can be booked safely | ~10 |
| Sprint 3 | 26 Oct to 6 Nov | A clinic can run its day, from check-in to signed note | ~10 |
| Sprint 4 | 9 to 20 Nov | A completed visit turns into a claim | ~11 |
| Sprint 5 | 23 Nov to 4 Dec | Patients use the portal | ~10 |
| Sprint 6 | 7 to 18 Dec | Admins have oversight, and the system holds full data volume | ~10 |

### Foundation

Workspace and tooling, base schema, permission table, API and worker shells, outbox, both web
shells, test harness, Compose, and CI with a clean-clone check.

### Sprint 1: people and access

- Sign-in, sessions, mock MFA, password reset, account lockout
- Clinics, staff and role assignments
- Register, find and edit patients, with contacts and insurance
- Audit events for patient reads and writes

### Sprint 2: booking

- Availability, exceptions, appointment types and slot search across time zones
- Book, reschedule and cancel, with concurrent requests handled
- Clinic day and week views
- Consent records

### Sprint 3: running the day

- Check-in, visits, notes with signing and amendments
- Allergies, attachments, record history
- Reminders by mock email and SMS
- **Several owners:** a cancellation offers the slot to the waitlist

### Sprint 4: from visit to claim

- Prescriptions and lab orders, sent to the mock partners, with signed webhooks coming back
- **Several owners:** a completed visit creates charges, a claim and audit entries
- **Several owners:** break-glass across records, orders and results
- Claim status and the rejected claims worklist

### Sprint 5: the portal

- Patient sign-in, appointments and online booking
- **Several owners:** released results reach the portal
- Messages with the care team
- Statements and mock payments
- **Several owners:** withdrawn consent stops messages

### Sprint 6: oversight and scale

- Audit search and break-glass review
- Utilisation, no-show and claims ageing reports
- Service clients, rate limits per client, API versioning in use
- Full seed, and fixes for what it shows

## After the sprints

1. **Data:** one command builds the full seed. A small seed is used by Compose and tests.
2. **Working here:** a complete README and CONTRIBUTING guide, the backlog, and open pull
   requests.

## Done

A stage is done when all of these are true:

- Lint, type checks and tests pass in CI on `main`.
- `docker compose up` works from a clean clone, with migrations and the small seed.
- A Playwright test covers the stage's main journey.
- A sprint note in `docs/sprints` says what shipped, what slipped, and why.
