# Architecture decision records

An ADR records a decision that is expensive to reverse, along with what we gave up. Smaller
calls go in the [decisions log](../decisions-log.md).

| ADR | Decision | Status |
| --- | --- | --- |
| [1](0001-modular-monolith.md) | One API and one worker, split into modules | proposed |
| [2](0002-tenancy.md) | Tenancy in the application and in foreign keys, without row-level security | proposed |
| [3](0003-permissions.md) | One permission table and field groups | proposed |
| [4](0004-audit-and-break-glass.md) | Audit before the response, and time-limited break-glass | proposed |
| [5](0005-booking-and-time.md) | Lock the provider to book, and keep clinic hours as local time | proposed |
| [6](0006-events-and-partners.md) | Transactional outbox, idempotent consumers, signed webhooks | proposed |
| [7](0007-sessions-and-api.md) | Server-side sessions, versioned paths, rate limits in Redis | proposed |
| [8](0008-migrations.md) | Expand, migrate, contract | proposed |

To add one, copy the headings of an existing ADR and take the next number. Do not edit an
accepted ADR to change its decision. Write a new one that replaces it.
