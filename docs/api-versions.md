# Versions of the API

Versions are in the path and belong to a route, not to the whole API
([ADR 7](adr/0007-sessions-and-api.md)). Every route is version 1 until it says otherwise. So
far one route has a second version: `GET /api/v2/appointments`.

## When a new version is needed

Adding a field to an answer, or an optional field to a request, is not a breaking change.
Make it in the version that exists.

A new version is needed when a reader that works today would stop working: a field is removed
or renamed, changes its type or its meaning, a list starts to come in pages, or something
optional becomes required. The web apps can move in the same pull request. Service clients
cannot, because they release on their own schedule, and that is why the old shape stays for a
while.

## Adding a version

1. Add the new shape to `packages/contracts` beside the old one, with the version in its
   name (`scheduleV2`). Leave the old contract alone.
2. Add a method with `@Version('2')` to the same controller, with the same permission as
   version 1.
3. Keep one read or one change in the service for both versions. Who may ask, what is found
   and what the audit log says are decided there. Each version gets only a function of its own
   that names its fields one by one. See `scheduled` in
   `apps/api/src/modules/scheduling/appointments.service.ts`.
4. Add the route to `ROUTES` in `apps/api/test/permissions/routes.spec.ts`. That test then
   calls the new version as every role.
5. Write a test that holds the versions side by side, like
   `apps/api/test/scheduling/versions.spec.ts`: each shape in full, and the same refusals,
   errors and audit entries from both.
6. Mark the old method with `@Deprecated({ since, sunset })` from
   `apps/api/src/platform/versions.ts`, and write both dates in the
   [decisions log](decisions-log.md).

## What a deprecated version sends

| Header | Standard | Format | Example |
| --- | --- | --- | --- |
| `Deprecation` | RFC 9745 | A structured-field date: `@` and the seconds since 1970 | `@1797292800` |
| `Sunset` | RFC 8594 | An HTTP date | `Wed, 31 Mar 2027 23:59:59 GMT` |

`Deprecation` says since when the version is no longer the one to use. `Sunset` says from
when it may stop answering, and is never earlier. The headers are on every answer of the
route itself, errors included. A caller the guard turns away, with 401 or 403, gets none.

A deprecated version is frozen. It still gets fixes for security and for wrong data, and
nothing else.

## Versions in use

| Route | Version | State | Deprecated | Sunset |
| --- | --- | --- | --- | --- |
| `GET /appointments` | 1 | Deprecated. The staff web app still reads it | 15 Dec 2026 | 31 Mar 2027 |
| `GET /appointments` | 2 | Current | | |

What changed in version 2 of `GET /appointments`:

- The answer comes in pages, with `cursor` and `limit` like the other lists. Version 1 sends
  up to seven days at once.
- `clinic` and `provider` are small objects with a name. Version 1 gives `clinicId`,
  `providerId` and `timeZone`.
- `startsAt` and `endsAt` are on the clinic's clocks and carry the offset:
  `2026-12-14T09:00:00-06:00`. They are still exact moments. `localDate` and `localTime` are
  gone, because the date and the time of day can now be read from the start itself.

## Retiring a version

1. Move our own readers first. Search the web apps for the old path.
2. Keep the old version for at least one sprint after it was deprecated, and until its
   sunset date has passed. Before that date, the request log shows who still calls it.
3. Then remove the method, its contract, its view function and its row in `ROUTES`, and its
   half of the test of step 5 above. The route then answers 404 `route-not-found` like any
   unknown path.
4. Update the table above, and note the removal in the decisions log.
