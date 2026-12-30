# ADR-0029: Transient failures answer 503 + Retry-After; the browser reports its own errors

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0009](0009-error-handling-problem-json.md), [ADR-0025](0025-connection-tolerant-not-offline-first.md)

## Context

Before Phase 10 every unexpected failure was a `500 INTERNAL`: "a bug, don't retry". But many
failures are **not bugs** and go away on their own:

- a query hits `statement_timeout` because the database is briefly overloaded;
- PostgreSQL aborts a transaction to break a **deadlock** (`40P01`) or a serialization conflict
  (`40001`);
- the pool can't get a connection in time, or the database is restarting;
- the password-check gate is full (ADR-0028).

Calling these 500 makes the browser give up and shows the user "Something went wrong" when
trying again a second later would work. And when a real bug happens in the **browser** (a render
crash, a failed lazy chunk), nobody on the team ever hears about it.

## Options considered

1. **Retry inside the API.** Hides the problem, can make overload worse (every request doubles),
   and is unsafe for commands that are not idempotent.
2. **Tell the caller it is temporary (503 + Retry-After) and let it retry**, with the idempotency
   keys we already have making command retries safe (ADR-0016).
3. Error tracking for the browser: **a hosted service (Sentry)** now, or **our own small endpoint**
   that writes browser errors into the API logs.

## Decision

Option 2 for transient failures, and our own endpoint for browser errors now (Sentry in Phase 11).

**API** (`apps/api/src/lib/pg-errors.ts`, `lib/concurrency-gate.ts`):

| Cause                                                                                                | Response                                                |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `57014` statement timeout                                                                            | `503 DATABASE_TIMEOUT`, `Retry-After: 5`                |
| `40001` serialization, `40P01` deadlock                                                              | `503 TRANSIENT_CONFLICT`, `Retry-After: 1`              |
| `08xxx` connection, `53300` too many connections, `57P01–03` restarting, socket errors, pool timeout | `503 SERVICE_UNAVAILABLE`, `Retry-After: 10`            |
| password-check gate full                                                                             | `503 SERVICE_UNAVAILABLE`, `Retry-After: 5`             |
| `22003` number out of range (e.g. qty too big)                                                       | `422 NUMBER_OUT_OF_RANGE` (the user's fix, not a retry) |

503s are logged at **warn** (expected under load), 500s at **error** (a bug).

**Browser** (`apps/web/src/app/query-client.ts`, `lib/error-text.ts`):

- TanStack Query retries **only** transient codes, waiting what `Retry-After` says (otherwise
  exponential back-off, max 10 s). 4xx are never retried.
- `ErrorPanel` turns each code into words a warehouse user understands ("The server is busy. Try
  again in a moment."), shows **Try again** only when a retry can help, and shows the
  **reference id** (`requestId`) with a Copy button, so support can find the exact log line.
- A **connection banner** appears when the API can't be reached at all, probes every 5 s, and
  refreshes the screen when the API is back.

**Client error reports** (`POST /api/v1/client-errors`, no login needed):

- The browser reports render crashes, unhandled errors and promise rejections, failed lazy
  chunks, and unexpected API responses (5xx, invalid payload). Never 4xx or "offline".
- The report holds: kind, message, first 15 lines of the stack, the **path without query string**
  (it can contain search terms), requestId, status, release. No user name, no cookies
  (`credentials: 'omit'`).
- Limits: the same message at most once a minute, 10 per page load; the server allows 20 per
  minute per IP and validates the body (max lengths). It answers `204` and writes one **warn** log
  line `client error: <kind>`, which shows up next to the API's own logs. Reports are logged,
  never stored in the database.

## Consequences

- Good: a database hiccup becomes a short delay instead of an error screen; commands are retried
  safely because of idempotency keys.
- Good: browser crashes are visible in the same logs, correlated by requestId, at zero cost.
- Trade-off: our endpoint has no grouping, alerting or source-map stack decoding. At more than a
  couple of clients, Sentry (or similar) replaces it (Phase 11); the browser side changes in one
  file (`lib/error-reporting.ts`).
- Trade-off: an anonymous endpoint can be spammed; the rate limit and size limits bound the cost
  to a few log lines.
