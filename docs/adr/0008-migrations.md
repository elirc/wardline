# 8. Expand, migrate, contract

Status: proposed

## Context

Clinics work long days in several time zones, so there is no quiet hour for an outage. During
a deployment the old and the new code run against the same schema. The largest tables hold
hundreds of thousands to millions of rows.

## Options

1. **Take the system down to migrate.** Simple, and not acceptable to clinics.
2. **One migration per change, applied while running.** Works until one of them locks a busy
   table or breaks the old code.
3. **Split risky changes into steps that are each safe.**

## Decision

Option 3.

1. **Expand.** Add the new column, table or index. Old code ignores it.
2. **Migrate.** Write to both places. Backfill in batches from a worker job.
3. **Contract.** Remove the old shape in a later release, once nothing reads it.

Rules for migration files:

- Set `lock_timeout` to 3 seconds, so a blocked migration fails instead of queueing traffic
  behind it.
- Build indexes on existing tables with `CREATE INDEX CONCURRENTLY`, alone in their migration.
- Add constraints as `NOT VALID` and validate them in a separate step.
- Do not backfill data inside a schema migration.
- Say in the pull request how to roll back.

Risky behaviour goes behind a feature flag stored per clinic group, so that turning it off does
not need a deployment.

## Consequences

- A rename takes three releases, not one.
- Prisma writes the first draft of each migration, and a person edits the SQL.
- CI applies every migration to an empty database and checks for drift from the schema. It
  cannot show how long a lock lasts on a big table. The full seed can.
