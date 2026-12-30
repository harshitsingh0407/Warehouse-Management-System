# ADR-0028: Per-user rate limits, login spraying limits and a strict web CSP

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0004](0004-auth-jwt-refresh-rotation.md), [ADR-0009](0009-error-handling-problem-json.md)

## Context

Until Phase 9 the API had one rate limit: requests **per IP address**. That has two problems:

1. A whole warehouse often shares **one public IP** (the office router). Twenty scanners behind it
   look like one very busy client, so a per-IP limit low enough to stop abuse blocks real work.
2. It says nothing about **who** is sending. One leaked token can still flood the API from many IPs.

The security review also found that sign-in was limited **per account** only (IP + email), so an
attacker could try one common password against many emails (**password spraying**) and each
attempt cost the server an argon2 hash (~50 ms of CPU): a cheap way to slow the API down.

On the web side, the app was served without a Content Security Policy, so an injected `<script>`
(an XSS bug) would run with full access to the page and its access token.

## Options considered

1. **Keep per-IP only, raise the number.** Simple; doesn't stop a single abusive user.
2. **Per-IP (generous) + per-user (after authentication) + login limits by IP and by IP+email.**
3. **An API gateway** (Cloudflare, Kong, AWS API Gateway) doing all limiting. Right at scale, but a
   new paid service for a 1–2 client demo.
4. **Lock an account after N failures, from any IP.** Stops spraying on one account, but lets
   anyone lock any user out by typing their email wrongly ten times: a denial of service.

## Decision

Option 2, in code (`apps/api/src/middleware/security.ts`):

| Limit                            | Key                  | Default     | Counts                   |
| -------------------------------- | -------------------- | ----------- | ------------------------ |
| `RATE_LIMIT_PER_MINUTE`          | IP                   | 1200 / min  | every API request        |
| `USER_RATE_LIMIT_PER_MINUTE`     | user id (after auth) | 300 / min   | every authenticated call |
| `LOGIN_RATE_LIMIT_PER_15_MIN`    | IP + email           | 10 / 15 min | failed sign-ins only     |
| `LOGIN_IP_RATE_LIMIT_PER_15_MIN` | IP                   | 30 / 15 min | failed sign-ins only     |
| `CLIENT_ERROR_LIMIT_PER_MINUTE`  | IP                   | 20 / min    | browser error reports    |

- `authenticated(authenticate, userRateLimit)` runs the per-user limit **right after** the token
  is checked, so it is keyed by the real user, never by a header the caller controls.
- Password checks go through a **concurrency gate** (`PASSWORD_CHECK_CONCURRENCY` = 4 at a time,
  `PASSWORD_CHECK_QUEUE` = 50 waiting). When both are full the API answers **503 + Retry-After**
  instead of queueing forever (see ADR-0029).
- **No account lock-out across IPs** (option 4 rejected): the IP limit stops spraying from one
  place; a distributed attack is a job for a gateway/WAF (option 3) later.
- All limits answer RFC 9457 problem+json `429 RATE_LIMITED` with `Retry-After` and the standard
  `RateLimit` headers.

Web: the production build is served with strict security headers, the same in `vite preview`
(used by the E2E tests) and in nginx (`apps/web/security-headers.ts` is the single source):

- `Content-Security-Policy`: `default-src 'self'`, `script-src 'self'` (no inline scripts, no
  `eval`), `connect-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`,
  `form-action 'self'`, images from `self`, `data:` and `blob:` (QR labels and camera frames).
  `style-src` allows `'unsafe-inline'`: the dialog library (Radix) and toasts (sonner) inject
  small `<style>` tags. Inline CSS cannot run code, so this is an accepted trade-off.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: strict-origin-when-cross-origin`, a `Permissions-Policy` that allows the
  camera for this site only, `Cross-Origin-Opener-Policy: same-origin`.
- A unit test (`src/security-headers.test.ts`) fails if the nginx copy drifts from the source.
- Source maps are built `hidden`: generated for error tracking, not linked from the bundle.

The E2E tests fail on any CSP violation logged in the browser console.

## Consequences

- Good: one shared office IP no longer throttles a warehouse; one noisy user is throttled alone;
  spraying from one IP stops after 30 failures; argon2 can't be used to exhaust the CPU.
- Good: an XSS bug can't load a script from elsewhere or send data to another host.
- Trade-off: limits live **in memory per API instance**. With two or more instances each keeps its
  own count (a user effectively gets N × the limit). At that point move the store to Redis
  (`rate-limit-redis`) or to the gateway (handbook 11).
- Trade-off: a successful login from a blocked IP is also refused until the window ends (the
  limiter counts failures, but blocks everything once over). Restarting the API clears it.
- Trade-off: any future inline script or third-party script (analytics, chat widget) must be added
  to the CSP deliberately. That is the point.
