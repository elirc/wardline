# 7. Server-side sessions, versioned paths, rate limits in Redis

Status: accepted

## Context

Staff share computers, change roles and leave. Access has to end the moment an admin removes
it. Other internal services will read reports and availability, and they release on their own
schedule.

## Options for sessions

1. **Signed tokens (JWT).** No lookup, and no way to revoke one before it expires without
   adding the lookup back.
2. **Opaque tokens with a server-side session.** One indexed lookup per request.

## Decision

Option 2.

- The cookie is `HttpOnly`, `Secure`, `SameSite=Lax` and holds a random token. The database
  stores only its hash. Roles are read on each request.
- Staff sessions end after 15 idle minutes or 12 hours. Patient sessions end after 30 idle
  minutes.
- A request that an app makes by itself on a timer, such as the question for new
  notifications, needs a live session and does not count as activity. A screen that nobody
  touches still reaches the idle limit.
- Passwords use Argon2id. Staff need a second step at sign-in. It is a mock: the code appears
  on the `mock-partners` page. Until the second step is done, the session opens nothing
  except the sign-in routes themselves.
- Five wrong passwords lock the account for 15 minutes. A locked account, a wrong password
  and an unknown address get the same answer.
- Requests that change something must come from our own origin: the `Origin` header has to
  name one of the two web apps. Requests without the session cookie are exempt, because
  there is nothing in them that another site's page could borrow.

For the API:

- Versions are in the path, per route: `/api/v1/...`. Adding a field is not a breaking change.
  Removing or renaming one is, and needs a new version. The old one stays for at least one
  sprint and sends a `Deprecation` header.
- Rate limits are counted in Redis, per account, API key or address. Sign-in and patient search
  have lower limits.
- If Redis is down, ordinary limits are skipped and the failure is logged. Sign-in falls back
  to the failure count on the account.
- The caller's address is taken from `X-Forwarded-For` only when the request comes from a
  proxy listed in `TRUSTED_PROXIES`. Otherwise it is the address of the connection.

## Consequences

- Removing a role takes effect on the next request.
- Each request reads the session and the roles. We will measure this before caching it.
- Two versions of a route have to give the same permission answers. The permissions tests cover
  each version.
