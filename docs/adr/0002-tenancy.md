# 2. Tenancy in the application and in foreign keys, without row-level security

Status: accepted

## Context

All clinic groups share one database. Showing one group's patients to another would be the
worst failure this product can have. Staff can work at several clinics in a group.

## Options

1. **A database or schema per group.** Strong separation. Migrations run once per group, and
   operations staff need tooling to work across groups.
2. **Shared tables with PostgreSQL row-level security (RLS).** The database refuses foreign
   rows even when a query is wrong.
3. **Shared tables, scoped by the application, with the group in every foreign key.**

## Decision

Option 3.

- Each tenant table has `clinic_group_id`, and foreign keys include it.
- Services receive a Prisma client that is already scoped to the caller's group. It adds the
  filter to reads and the value to writes.
- Clinic access is a permission question, not a tenancy question. See [ADR 3](0003-permissions.md).

We tested RLS as a second barrier. PostgreSQL applies the policy before any operator that is
not marked leakproof, and the trigram operators are not, so name search cannot use its index.
On PostgreSQL 18 with 100,000 names in six groups, one search took 2 ms without RLS and 97 ms
with it, and the gap grows with the size of the group. RLS also needs a session variable set
inside a transaction for every query, which Prisma turns into extra round trips.

That is a cost, not a blocker. We accept weaker protection against our own mistakes in return
for simpler and faster queries, which is reasonable only while all data is synthetic.

## Consequences

- Raw SQL skips the scoped client. It is allowed only in files named `*.sql.ts`, which need a
  platform review and a test that uses two groups.
- The composite foreign keys stop cross-group references. They do not stop cross-group reads.
- Tests seed two groups by default and check that the second never appears.
- Revisit RLS if a cross-group read ever reaches `main`, or before any real data is stored.
