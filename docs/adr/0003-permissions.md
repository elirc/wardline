# 3. One permission table and field groups

Status: proposed

## Context

Seven roles see different parts of the same record. A receptionist needs a phone number and
must not see a visit note. People hold different roles at different clinics. Rules scattered
through controllers would drift apart, and nobody could say who can see what.

## Options

1. **Role checks in each handler.** Simple, and impossible to review as a whole.
2. **A policy engine** such as OPA or Cedar. Powerful, with another language to learn and
   another service to run.
3. **A typed table in our own code**, checked in fixed places.

## Decision

Option 3. `packages/permissions` holds one table: permission, role and reach (`clinic`,
`group`, `own` or nothing). It mirrors the [permissions matrix](../permissions-matrix.md),
and a test compares the two.

There are three checks, and each answers a different question:

| Check | Question | Where |
| --- | --- | --- |
| Route | Can this role do this anywhere? | Guard, from the route's declaration |
| Row | Can this person do it to this row? | Domain service |
| Field | Which parts may they see? | Response mapper, by field group |

Whatever is not allowed is refused. Withheld field groups are left out of the response and
named in `withheld`. We do not send masked values, because a masked value looks like data.

## Consequences

- One page answers "who can see this?", and an auditor can read it.
- Each new field needs a field group. The mapper refuses to compile without one.
- The route check trusts the declaration. A route that declares the wrong permission passes
  it, so reviewers must compare the declaration with what the route returns.
- The web apps use the same table to hide buttons. That is for convenience, not for security.
