# Phase 10 — Hardening: security, error paths, accessibility, E2E, load

- **Date:** 2026-12-28
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16 on port 5435)
- **Commits:** none yet (by decision)

---

## 1. Goal

Phases 1–9 built every feature of the demo. Phase 10 makes it **trustworthy** before it goes on
the internet in Phase 11:

- **Secure**: no user can see or change what they shouldn't, and the API can't be flooded
  cheaply.
- **Honest when it fails**: a busy database, a dropped connection or a browser crash each get a
  clear message, a safe retry and a reference id, instead of "Something went wrong".
- **Accessible**: usable with a keyboard and a screen reader; readable contrast.
- **Proven**: the client demo runs by itself in a real browser on every push; the API contract is
  checked from outside; load and race conditions are measured, not assumed.

Decisions approved in the plan: **A** Row-Level Security becomes its own Phase 10b; **B**
Playwright + axe, local Edge, CI Chromium; **C** own Node load-test script, no new dependency;
**D** own `POST /client-errors` endpoint now, Sentry in Phase 11; **E** a read-only Audit log page;
**F** a Postman collection run with Postman CLI (no Postman sign-in turned out to be needed).

---

## 2. What changed

### `packages/shared`

| File                   | Change                                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `src/errors.ts`        | Codes `DATABASE_TIMEOUT`, `TRANSIENT_CONFLICT` (503), `NUMBER_OUT_OF_RANGE` (422)                        |
| `src/audit.ts`         | **New.** `AuditListQuerySchema`, `AuditEventSchema`, list response                                       |
| `src/client-errors.ts` | **New.** `ClientErrorReportSchema` (kind, message, stack, path, requestId, status, release; max lengths) |

### `apps/api`

| Path                                                  | Purpose                                                                                                                                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lib/pg-errors.ts`                                    | `translateTransientError`: 57014 / 40001 / 40P01 / 08xxx / pool timeout → 503 + Retry-After; 22003 → 422                                                                                                                       |
| `middleware/error-handler.ts`                         | Uses it; 503 logged at warn                                                                                                                                                                                                    |
| `middleware/security.ts`                              | `userRateLimit`, `authenticated()`, `loginRateLimit` (per IP **and** per IP + email), `clientErrorRateLimit`                                                                                                                   |
| `middleware/authenticate.ts`, `require-permission.ts` | `markGuard` / `guardKind` markers                                                                                                                                                                                              |
| `lib/concurrency-gate.ts`                             | **New.** N at a time, short queue, 503 when full                                                                                                                                                                               |
| `lib/logger.ts`                                       | `serializeError` redacts `params` / `parameters` (SQL parameters) at any depth                                                                                                                                                 |
| `config/env.ts`                                       | `RATE_LIMIT_PER_MINUTE` 1200, `USER_RATE_LIMIT_PER_MINUTE` 300, `CLIENT_ERROR_LIMIT_PER_MINUTE` 20, `LOGIN_IP_RATE_LIMIT_PER_15_MIN` 30, `PASSWORD_CHECK_CONCURRENCY` 4, `PASSWORD_CHECK_QUEUE` 50                             |
| `modules/auth/auth.service.ts`                        | argon2 through the gate; `me()` rejects a deactivated organization                                                                                                                                                             |
| `middleware/idempotency.ts`                           | Request hash includes the user id (M3)                                                                                                                                                                                         |
| `modules/inventory/*`                                 | Bins with an open count hidden from Stock/Ledger without `counts:approve` (M1)                                                                                                                                                 |
| `modules/inbound/inbound.service.ts`                  | Void only by the receiver or `inbound:manage` (L2)                                                                                                                                                                             |
| `modules/tasks/*`                                     | `MAX_TASKS_IN_PROGRESS = 5` (L3)                                                                                                                                                                                               |
| `modules/audit/*`                                     | **New** read API `GET /audit` (repository, service, routes)                                                                                                                                                                    |
| `modules/client-errors/*`                             | **New** `POST /client-errors` → warn log                                                                                                                                                                                       |
| `app.ts`                                              | `requireAuth = authenticated(authenticate, userRateLimit)`; mounts `/audit`, `/client-errors`                                                                                                                                  |
| tests                                                 | **New:** `route-guards.test.ts`, `tenant-isolation.int.test.ts`, `audit.int.test.ts`, `client-errors.test.ts`, `concurrency-gate.test.ts`, `logger.test.ts`; additions in auth, inventory, count, inbound, error-handler, pool |

No migration.

### `apps/web`

| Path                                                                                                 | Purpose                                                                                 |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `security-headers.ts`, `nginx-security-headers.conf`, nginx template, `Dockerfile`, `vite.config.ts` | One set of security headers + CSP for `vite preview` and nginx; hidden source maps      |
| `lib/api-client.ts`                                                                                  | `ApiError.retryAfterSeconds` from the header                                            |
| `lib/error-text.ts`, `components/ui/error-panel.tsx`                                                 | **New.** Error → words; panel with Try again and a copyable reference id                |
| `lib/api-health.ts`, `components/connection-banner.tsx`                                              | **New.** Reachability store, probe, banner                                              |
| `lib/error-reporting.ts`                                                                             | **New.** Browser error reports (dedupe, cap, no query string, never throws)             |
| `app/query-client.ts`                                                                                | Retries only transient codes, obeys Retry-After; reports unexpected errors              |
| `app/route-a11y.tsx`, `lib/page-title.ts`                                                            | **New.** Titles from `<h1>`, focus after navigation, skip link                          |
| `app/root-layout.tsx`, `app/ops-layout.tsx`                                                          | Skip link, banner, `<main id="main">`, "Audit log" nav link                             |
| `app/route-error.tsx`, `main.tsx`                                                                    | Reports crashes; "new version available" for failed chunks; auto-reload once a minute   |
| `features/audit/*`                                                                                   | **New.** Audit log page (filters, paging)                                               |
| 16 pages                                                                                             | Load errors use `ErrorPanel`; contrast fixes in 7 places                                |
| `playwright.config.ts`, `e2e/*`                                                                      | **New.** 4 spec files, helpers                                                          |
| `package.json`                                                                                       | Script `e2e`; dev dependencies `@playwright/test` 1.66.1, `@axe-core/playwright` 4.14.1 |

### Repository

| Path                                                           | Purpose                                             |
| -------------------------------------------------------------- | --------------------------------------------------- |
| `postman/wms-api.postman_collection.json`, `postman/README.md` | **New.** API contract smoke tests                   |
| `scripts/load-test.mjs`                                        | **New.** `pnpm load-test`                           |
| `scripts/check-secrets.mjs`, `scripts/check-licenses.mjs`      | **New.** `pnpm security` (secrets, licences, audit) |
| `.github/workflows/ci.yml`                                     | New `security` and `e2e` jobs                       |
| `eslint.config.js`                                             | `scripts/**/*.mjs` may use `console`                |

### Docs

ADR [0028](../adr/0028-per-user-rate-limits-and-web-csp.md),
[0029](../adr/0029-transient-errors-and-client-error-reports.md),
[0030](../adr/0030-e2e-and-accessibility-with-playwright-and-axe.md); handbook
[04 §18](../handbook/04-backend.md#18-hardening-patterns-phase-10),
[05 §10](../handbook/05-auth-rbac.md#10-phase-10-security-review-what-was-found-and-fixed),
[06 §16–17](../handbook/06-frontend.md#16-when-things-go-wrong-error-panel-connection-banner-error-reports-phase-10),
[08 §8](../handbook/08-testing.md#8-phase-10-tests-from-the-outside),
[11 §7](../handbook/11-scaling.md#7-measured-load-and-concurrency-phase-10); glossary, conventions,
architecture, CHANGELOG.

---

## 3. Data flow walkthrough — the database hiccups during a pick

```mermaid
sequenceDiagram
  participant U as Operator (browser)
  participant Q as TanStack Query
  participant A as API
  participant D as PostgreSQL
  participant L as Logs
  U->>Q: Confirm pick (Idempotency-Key K)
  Q->>A: POST /tasks/:id/complete
  A->>D: BEGIN … SELECT … FOR UPDATE
  D-->>A: 40P01 deadlock detected (rolled back)
  A->>A: translateTransientError → 503 TRANSIENT_CONFLICT
  A->>A: idempotency: non-2xx → release key K
  A->>L: warn {code, pgCode: 40P01, requestId}
  A-->>Q: 503 problem+json, Retry-After: 1
  Q->>Q: transient → wait 1 s
  Q->>A: POST again (same key K)
  A->>D: BEGIN … COMMIT
  A-->>Q: 200
  Q-->>U: "Picked" (the user saw only a short spinner)
```

If the API can't be reached at all, the request fails with `NETWORK_ERROR`, the connection
banner appears, the mutation pauses (ADR-0025), and it resumes when the banner's probe sees the
API again. If something unexpected happens (a 500 or a render crash), the user sees an
`ErrorPanel` with a reference id, and the browser sends a report to `/client-errors`, which lands
in the same logs with the same id.

---

## 4. Key concepts introduced

| Concept                                           | Where to read                |
| ------------------------------------------------- | ---------------------------- |
| Transient vs permanent errors; 503 + Retry-After  | 04 §18.1, ADR-0029           |
| Guard markers and a test that walks every route   | 04 §18.2                     |
| Concurrency gate (bulkhead) for CPU-heavy work    | 04 §18.3                     |
| Rate limits per IP, per user, per sign-in target  | ADR-0028                     |
| Password spraying, and why no account lock-out    | 05 §10                       |
| CSP and the other security headers                | ADR-0028                     |
| Error panel, reference ids, browser error reports | 06 §16                       |
| Titles, focus management, skip link, contrast     | 06 §17                       |
| E2E with Playwright, accessibility with axe       | 08 §8, ADR-0030              |
| Contract tests with Postman CLI                   | 08 §8.4, `postman/README.md` |
| Load test: p50/p95/p99, race on the last units    | 11 §7                        |

---

## 5. Why this design & how it scales

- **Fix the class of bug, not the instance.** The route-guard test makes "forgot the permission
  check" impossible to merge; the tenant-isolation sweep covers every id endpoint; axe covers
  every page. Each new route or page is checked without anyone remembering to.
- **Fail honestly.** A 503 with Retry-After lets the client wait the right time; idempotency keys
  make the retry safe. A 500 now really means "a bug", which makes alerts meaningful.
- **Cheap defences first.** Rate limits, the gate, headers and redaction are a few hundred lines
  and no service. A gateway/WAF, Redis counters and Sentry come when there are several instances
  and clients (Phase 11+).
- **Test what the client sees.** The demo flow in Playwright is the exact story told in the
  meeting; if it breaks, CI says so before the client does.
- **Deviations from the plan:**
  - Load-test "write" uses stock **moves** between two bins instead of full receive + putaway
    cycles: it exercises the same posting path and row locks with far less setup; receive and
    putaway are covered by the E2E demo flow.
  - Postman CLI needed **no sign-in**, so no account question arose.
  - `.env.example` could not be edited from this session (blocked by the permission settings);
    the new variables are listed in §6 to add by hand.
- **At 1,000 clients:** limits move to Redis or the gateway (per-tenant quotas); Sentry replaces
  the log-only error endpoint; the load test runs against staging after each deploy; sums move to
  `bigint`; E2E runs in parallel with one database per worker; RLS (Phase 10b) makes the database
  itself refuse cross-tenant reads, as a second wall behind the `org_id` filters.

---

## 6. How to run & verify

New environment variables (all optional, defaults shown). Add them to `.env.example` and your
`apps/api/.env` if you want to change them:

```
RATE_LIMIT_PER_MINUTE=1200
USER_RATE_LIMIT_PER_MINUTE=300
CLIENT_ERROR_LIMIT_PER_MINUTE=20
LOGIN_IP_RATE_LIMIT_PER_15_MIN=30
PASSWORD_CHECK_CONCURRENCY=4
PASSWORD_CHECK_QUEUE=50
```

Everyday checks (no database changes beyond the test database):

```powershell
pnpm check
```

```powershell
pnpm build
```

```powershell
pnpm security
```

Try the error paths in the browser with `pnpm dev` (your normal setup):

1. Stop the API (Ctrl+C in its terminal) while on Stock → the **connection banner** appears;
   start it again → the banner goes away and the page refreshes by itself.
2. Sign in as `manager@…` → **Audit log** in the nav → filter by area "Sign-in".
3. Press **Tab** once on any page → "Skip to main content".

End-to-end, Postman and load tests **change data**: run them only against a database you reset
first, never `wms_dev` (handbook 08 §8.3, 11 §7).

### Results on 2026-12-28

**Automated checks** (`pnpm check`):

| Package       | Tests | Notes                                                                                             |
| ------------- | ----- | ------------------------------------------------------------------------------------------------- |
| `@wms/shared` | 28    | unchanged                                                                                         |
| `@wms/web`    | 56    | +20: error text, error reporting, audit formatting, page titles, security headers in sync         |
| `@wms/api`    | 214   | +38: transient errors, guards, tenant isolation, audit, client errors, gate, logger, review fixes |

**Build**: main bundle 583 kB (181 kB gzipped); +15 kB for error handling, banner, a11y and the
audit page. `pnpm security`: no secrets in files, all licences allowed, no known vulnerabilities
in production dependencies.

**E2E** (Playwright + axe, Edge, fresh `wms_test`): **15 / 15 passed** in ~40 s: demo flow
(10 steps), accessibility for login + manager / operator / viewer pages, keyboard, three error
states.

**Postman CLI**: 19 requests, **89 / 89 assertions passed**, average response 15 ms.

**Load test** (dev-mode API, rate limits raised for capacity; details in handbook 11 §7):

| Scenario | Result                                                  |
| -------- | ------------------------------------------------------- |
| read     | 434 req/s, p50 104 ms, p95 205 ms, p99 255 ms, 0 errors |
| write    | 122 moves/s, p95 208 ms, 0 errors, ledger = balances    |
| race     | 30 takers of the last 5 units → exactly 5 succeeded     |
| login    | 60 failed sign-ins → 30 × 401, 30 × 429, no 500         |

**Found and fixed by the new tests:** four colour-contrast failures (axe), three of them on
pages nobody had flagged by eye; a secret-scanner hit on a deliberately fake JWT in the Postman
collection (now built at run time).

**Not covered:** a screen-reader walkthrough by a person (axe checks rules, not experience); the
CI `e2e` job has not run yet (nothing pushed); the Postman CLI download in CI is untested until
Phase 11.

---

## 7. Common mistakes & debugging

| Symptom                                         | Cause / fix                                                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| E2E: "Set E2E_PASSWORD"                         | The tests need the seed password of the database the API uses, in an environment variable                |
| E2E demo flow fails at step 1–4 on a second run | ASN-1001 was already received. Reset the disposable database first                                       |
| E2E: `EBUSY … unlink … screencast`              | Windows antivirus reading a trace frame while Playwright deletes it; ignored in `afterAll`, harmless     |
| Every sign-in returns 429 after a load test     | The login burst tripped the per-IP limit (15 min). Restart the API (counters are in memory)              |
| Load test warns "429s seen"                     | You measured the rate limiter. Raise `RATE_LIMIT_PER_MINUTE` / `USER_RATE_LIMIT_PER_MINUTE` for capacity |
| A new route makes `route-guards.test.ts` fail   | Add `requirePermission(...)`, or add it to the public list with a comment saying why                     |
| axe: `color-contrast` on new text               | Use `slate-500`+ on white, `slate-600`+ on grey backgrounds (conventions §7)                             |
| CSP violation in the console of `vite preview`  | An inline script or external URL was added. Bundle it, or change `security-headers.ts` deliberately      |
| The connection banner never appears             | It shows on `NETWORK_ERROR` only; a 500 is an answer, so it shows an ErrorPanel instead                  |
| `pnpm security` fails on a test file            | A token- or key-shaped string. Build it at run time or use an obviously fake value                       |

---

## 8. Self-check questions

1. Why is a deadlock a 503 and not a 500? Why is it safe for the browser to retry the same
   command?
2. Why do we limit failed sign-ins per IP but not lock an account after N failures?
3. What does the concurrency gate protect, and why answer 503 instead of waiting longer?
4. How does `route-guards.test.ts` know whether a middleware is a guard?
5. A counter opens Stock while counting bin A-01-02. What do they see, and why?
6. What does `script-src 'self'` stop that React's escaping doesn't?
7. Why does the error panel show a reference id, and where would support look it up?
8. Why does the client-error report send the path without the query string?
9. Why move focus to the `<h1>` after navigation, and why not on the first page load?
10. In the race scenario, what in the database makes exactly 5 of 30 moves succeed?
11. Why do the E2E tests find buttons by their name instead of a CSS class?
12. Why run the E2E and load tests only against a freshly reset database?

---

## 9. What's next

**Phase 10b — Row-Level Security**: PostgreSQL policies so that every query is limited to the
current organization **by the database**, even if a repository forgets its `org_id` filter. Then
**Phase 11**: push to GitHub (personal account) and deploy (Netlify, Render, Neon), with Sentry and
the CI `e2e` job running for real.
