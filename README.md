# Wardline

> **This is a training codebase. It contains intentional flaws and is not for production or clinical use.**
> Every patient, staff member and record in it is generated. Do not put real personal or health data here.

Wardline is a patient management system for groups of clinics: scheduling, patient
records, orders, billing, a patient portal and reporting. It keeps records and moves work
along. It does not give clinical advice, check doses or suggest diagnoses.

## Status

Sprint 1 is being finished: sign-in, clinics and staff, and the patient register. `docker compose up`
runs all of it.

| Read | For |
| --- | --- |
| [Architecture](docs/architecture.md) | How the parts fit together |
| [Domain map](docs/domain-map.md) | Who owns what, and how domains talk |
| [Data model](docs/data-model.md) | Tables, states and deletion rules |
| [Permissions matrix](docs/permissions-matrix.md) | Role by resource by action |
| [ADRs](docs/adr/README.md) | Why the main choices were made |
| [Delivery plan](docs/delivery-plan.md) | Team, sprints and the definition of done |
| [Decisions log](docs/decisions-log.md) | Smaller calls |

## Signing in

`docker compose up` builds the system, runs the migrations and adds the small seed. `pnpm seed`
adds it to a database that is already running, and adds nothing the second time. It refuses to
run unless `SEED_DEVELOPMENT_DATABASE=yes` is set, as `.env.example` does, because these
accounts must never exist where real people sign in. If the seed stops because a row clashes
with one under another ID, the database was seeded by an older version: remove it with
`docker compose down -v` and start again. Staff sign in
at <http://localhost:5180>, and the code for the second step appears on
<http://localhost:3181>. The group is the first column, and everyone's password is
`wardline-demo`.

| Group | Address | Role | Clinic |
| --- | --- | --- | --- |
| `north-shore` | `physician@north-shore.example.com` | Physician | Lakeview Clinic |
| `north-shore` | `nurse@north-shore.example.com` | Nurse | Lakeview Clinic |
| `north-shore` | `front-desk@north-shore.example.com` | Front desk | Lakeview Clinic |
| `north-shore` | `billing@north-shore.example.com` | Billing | Lakeview Clinic |
| `north-shore` | `clinic-admin@north-shore.example.com` | Clinic admin | Lakeview Clinic |
| `north-shore` | `front-desk.harbor@north-shore.example.com` | Front desk | Harbor Point Clinic |
| `north-shore` | `physician.harbor@north-shore.example.com` | Physician and clinic admin | Harbor Point Clinic |
| `cedar-valley` | `physician@cedar-valley.example.com` | Physician | Cedar Valley Family Practice |
| `cedar-valley` | `nurse@cedar-valley.example.com` | Nurse | Cedar Valley Family Practice |
| `cedar-valley` | `front-desk@cedar-valley.example.com` | Front desk | Cedar Valley Family Practice |
| `cedar-valley` | `billing@cedar-valley.example.com` | Billing | Cedar Valley Family Practice |
| `cedar-valley` | `clinic-admin@cedar-valley.example.com` | Clinic admin | Cedar Valley Family Practice |
| either | `system-admin@wardline-operations.example.com` | System admin | Every clinic of the group |

There are 30 patients: 20 at North Shore and 10 at Cedar Valley. One in each group has a portal
account, `patient@north-shore.example.com` and `patient@cedar-valley.example.com`, and signs in
at <http://localhost:5181>.

The three clinics are in three time zones: Chicago, New York and Denver.

## End-to-end tests

The Playwright tests in `e2e/` expect the system to be running, and start nothing themselves.

```sh
docker compose up -d --build --wait
pnpm --filter @wardline/e2e exec playwright install chromium   # once
pnpm e2e
```

## About the team

The engineers named in commits, pull requests and reviews are fictional. AI agents play
them, and commit dates follow a simulated calendar so that the history reads like a real
project. Pull request and review timestamps on GitHub are real.
