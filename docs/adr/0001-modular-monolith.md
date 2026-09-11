# 1. One API and one worker, split into modules

Status: accepted

## Context

Wardline has ten domains and one team. Many operations touch several domains, and some of
them must succeed or fail together: closing a visit and writing its audit event, for example.

## Options

1. **A service per domain.** Clear boundaries and separate deployments. Cross-domain
   operations then need distributed transactions or compensation.
2. **One application with no internal rules.** Fast at first. Within months any code reads any
   table.
3. **One application with enforced module boundaries.**

## Decision

Option 3. There is one Nest API and one Nest worker over one PostgreSQL database. Each domain
is one or two modules that export services. ESLint refuses imports of another module's
internals. Slow or repeatable work runs in the worker, so it cannot hold up a request.

## Consequences

- One transaction can cover several domains when it has to.
- A module can become a service later, because callers use only its service and its events.
- The lint rule cannot see raw SQL. Reviewers have to catch a query on another domain's table.
- Everything deploys together, so a bad release affects every domain.
