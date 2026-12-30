# 08 — Testing: Vitest, Supertest, real Postgres, Playwright, Postman

> Sections 1–7 were written in Phase 1. Playwright (demo flow, accessibility), Postman contract
> tests and the load test were added in Phase 10 (§8).

---

## 1. What we test, and at which level

```mermaid
flowchart TB
  E2E["End-to-end (Playwright) — few<br/>whole demo in a real browser"] --- I
  I["Integration — many<br/>real Express app + real PostgreSQL"] --- U
  U["Unit — many, fast<br/>pure functions, schemas, middleware"]
```

| Level       | Tool                  | Example in Phase 1                                           | Speed  |
| ----------- | --------------------- | ------------------------------------------------------------ | ------ |
| Unit        | Vitest                | `parseEnv` rejects bad config; `translatePgError` mapping    | ms     |
| HTTP        | Vitest + Supertest    | `/health/ready` 503 when DB down; 404 problem+json; 429      | ms     |
| Integration | Vitest + real PG 16   | Pool connects; server is Postgres 16; ready=200 on real DB   | 100 ms |
| Contract    | Zod shared schemas    | Every health response parsed by `HealthResponseSchema`       | ms     |
| Client      | Vitest (+ fetch mock) | `apiFetch` maps problem+json / 502 / bad payload to ApiError | ms     |
| E2E         | Playwright            | (Phase 5+) receive → putaway → pick → ship in a browser      | s      |

**Principle for a WMS:** inventory logic is tested against a **real PostgreSQL**, not mocks.
Locking (`FOR UPDATE`), constraints and transactions are exactly what we need to prove, and a
mock can't reproduce them.

---

## 2. Vitest

A fast test runner with Jest-compatible API (`describe`, `it`, `expect`), native TypeScript and
ESM, using Vite's transformer. Each package has its own `vitest.config.ts`; `pnpm test` at the
root runs all of them.

```powershell
pnpm test                         # everything
pnpm --filter @wms/api test       # one package
pnpm --filter @wms/api test:watch # re-run on save
```

Node note: Vitest 5 lists Node 22/24/26; it runs fine on this laptop's Node 23 (same situation
as ESLint, see [ADR-0010](../adr/0010-node-and-pnpm-versions.md)). CI runs Node 24.

---

## 3. Supertest — HTTP tests without a port

```ts
const app = buildTestApp({ pingDatabase: () => Promise.reject(new Error('down')) });
const res = await request(app).get('/health/ready');
expect(res.status).toBe(503);
```

Supertest hands requests straight to the Express app in memory. Because `createApp()` receives
its dependencies ([chapter 04 §2](04-backend.md#2-files-and-their-single-responsibility)), each
test chooses: DB up, DB down, DB hanging forever (to test the timeout), production mode (to test
that error details are hidden), a tiny rate limit (to test 429).

[`test/helpers.ts`](../../apps/api/src/test/helpers.ts) provides `testConfig()` (valid config,
silent logs) and `buildTestApp()`.

---

## 4. Testing middleware in isolation

[`error-handler.test.ts`](../../apps/api/src/middleware/error-handler.test.ts) builds a
throwaway Express app with fake routes that throw specific errors, then asserts the HTTP result:

- `BusinessRuleError` → 422 with the right `code`, `type`, `instance`.
- async throw → caught (Express 5).
- `new Error('password=hunter2')` → generic 500, and the body does **not** contain `hunter2`
  or a stack trace. (Security properties deserve tests too.)
- Postgres `23505` → 409 `UNIQUE_VIOLATION`, constraint name not leaked.
- `validate()` → coerced values pass through; three invalid fields → one 400 listing all three.

---

## 5. Integration tests against real PostgreSQL

[`db/pool.int.test.ts`](../../apps/api/src/db/pool.int.test.ts) runs only when
`DATABASE_URL_TEST` is set (`describe.skipIf`):

| Where           | Database                               | How it's provided                      |
| --------------- | -------------------------------------- | -------------------------------------- |
| This laptop     | local PG 16.4, database `wms_test`     | `DATABASE_URL_TEST` in `apps/api/.env` |
| CI              | `postgres:16-alpine` service container | env var in `ci.yml`                    |
| Personal laptop | Testcontainers / compose (Phase 0b–2)  | —                                      |

Without a `wms_test` database these tests show as **skipped**, not failed.

**How the real-DB suite works (Phase 2)**

1. [`test/global-setup.ts`](../../apps/api/src/test/global-setup.ts) runs **once** per
   `pnpm test`: drops and recreates the schema in `wms_test` and applies every migration.
   This also proves the migrations themselves work on a clean database, every run.
2. Each test starts with [`truncateAll(db)`](../../apps/api/src/test/integration.ts): one
   `TRUNCATE … CASCADE` of every table (milliseconds) instead of re-migrating (seconds).
3. Fixtures like `createOrgWithUsers(db, 'ACME', [...])` insert exactly what a test needs.
4. `ctx.app({ now })` builds the **real** Express app on the real DB, with an injectable clock
   to test expiry without waiting 7 days.
5. Test files run one at a time (`fileParallelism: false`) because they share one database.

[`auth.int.test.ts`](../../apps/api/src/modules/auth/auth.int.test.ts) is the template for
feature tests: HTTP in → assertions on the response **and** on the rows written (only a hash
stored, rotation marks, audit rows, append-only trigger).

**Unit tests can't touch the DB by accident:** `buildTestApp()` injects `noDb`, a Proxy that
throws on any use. **Logs are tested too:** [`http-logger.test.ts`](../../apps/api/src/middleware/http-logger.test.ts)
captures real JSON log lines and asserts every line has the `requestId` and no token leaks
(this test was added after a live run showed the request id was missing).

---

## 6. Contract tests with shared schemas

API tests parse responses with the **same** `@wms/shared` schemas the browser uses:

```ts
const body = HealthResponseSchema.parse(res.body); // fails the test if the API breaks the contract
```

If someone renames `checks.database` to `checks.db` in the API, this test fails — before the web
app breaks in front of a client. Phase 10 adds the Postman collection run by Postman CLI in CI
as an external, black-box contract check.

---

## 7. What "green" means

`pnpm check` = format check + lint + typecheck + all tests. CI runs the same on Node 24 with a
real Postgres, plus builds both Docker images. Phase 1 result: **32 tests pass, 2 skipped**
(DB integration, pending your local `wms_test`).

---

## 8. Phase 10: tests from the outside

Phase 10 added three kinds of test that look at the system **from outside**, the way a user or
a client's system does ([ADR-0030](../adr/0030-e2e-and-accessibility-with-playwright-and-axe.md)).
At a glance (counts on 2026-12-28):

| Kind                       | Tool                          | Where                                     | Count                        |
| -------------------------- | ----------------------------- | ----------------------------------------- | ---------------------------- |
| Unit + integration         | Vitest (+ Supertest, real PG) | `apps/*/src/**/*.test.ts`                 | 214 API · 56 web · 28 shared |
| End-to-end + accessibility | Playwright + axe              | `apps/web/e2e/`                           | 15 tests                     |
| API contract (black box)   | Postman CLI                   | `postman/wms-api.postman_collection.json` | 19 requests, 89 assertions   |
| Load + concurrency         | `scripts/load-test.mjs`       | handbook 11 §7                            | 4 scenarios                  |

### 8.1 New API tests worth knowing

- **`middleware/route-guards.test.ts`**: walks every Express route and fails if one has no
  authentication or permission guard (handbook 04 §18.2).
- **`test/tenant-isolation.int.test.ts`**: an **admin of another organization** (every permission)
  calls every endpoint that takes a record id with the demo organization's ids → always 404
  (never 403: "exists but not yours" would leak that it exists). Create/move requests that point
  at the other tenant's records in the body are refused. Afterwards the demo organization's data
  is checked unchanged.
- Security-review regressions (handbook 05 §10): blind-count hiding, password spraying, cross-user
  idempotency replay, receipt void rights, the task cap.
- Transient errors: `pool.int.test.ts` proves a real statement timeout → 503 and an unreachable
  database → 503, not 500.

### 8.2 Playwright: a robot that clicks through the real app

```mermaid
flowchart LR
  PW[Playwright<br/>Edge / Chromium] --> P[vite preview :4174<br/>production build + CSP]
  P -- /api proxy --> A[API :3001]
  A --> D[(fresh wms_test)]
```

Playwright starts `vite preview` itself (`webServer` in `playwright.config.ts`). It does **not**
start the API or the database: tests change data, so you start them on a database you are happy
to wipe.

| Spec                    | What it proves                                                                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `demo-flow.spec.ts`     | The client demo, in order, on one page: check the truck in, receive 9 good + 1 damaged, put away, allocate SO-5001, pick (a wrong bin is refused), ship with a tracking number, open the packing slip |
| `accessibility.spec.ts` | Login page and every main page for manager, operator and viewer: one `<h1>`, title `"<h1> · WMS"`, no axe serious/critical issue, no CSP violation                                                    |
| `keyboard.spec.ts`      | Sign in with the keyboard only; first Tab = skip link; navigation moves focus to the new `<h1>`; focus is visible                                                                                     |
| `errors.spec.ts`        | A faked 503 shows "The server is busy" with the reference id and recovers on Try again; a dead API shows the connection banner; an unknown page has a title                                           |

How the tests find things: **by what a user sees** (`getByRole('button', { name: 'Confirm pick' })`,
`getByLabel('Carrier')`), never by CSS classes. If a test can't find a button by its name, a
screen reader can't either.

**axe** runs the WCAG 2.1 A + AA rules inside the page. Serious and critical findings fail the
test with a readable list ("color-contrast: 2.63:1 on `<span>` in …"); minor ones are attached as
notes. Its first run found four real contrast bugs.

### 8.3 Running E2E safely on this laptop

1. Reset a **disposable** database and start an API on it (port 3001). Never `wms_dev`: the demo
   flow ships the demo order and changes stock.
2. Build the web app once: `pnpm --filter @wms/web build`.
3. Give the tests the seed password **of that database** through an environment variable (never
   in a file in the repo) and run:

```powershell
$env:E2E_PASSWORD = "<seed password of the disposable database>"
pnpm --filter @wms/web e2e
```

Locally it uses Microsoft Edge (already installed). The demo flow can run only **once** per
reset (ASN-1001 is received after it); reset before running again. On failure,
`apps/web/test-results/` has a screenshot and a trace: `pnpm --filter @wms/web exec playwright show-trace <trace.zip>`
replays every step.

### 8.4 Postman CLI: the API contract from outside

See [`postman/README.md`](../../postman/README.md). The collection is read-only, signs in as admin
and viewer, and checks headers, problem+json errors, paging, permissions and reconcile. A
collection-level script checks **every** response for `X-Request-Id`, `nosniff` and < 2 s. Runs
without a Postman account.

### 8.5 In CI

The `e2e` job (`.github/workflows/ci.yml`) runs after `quality`: a fresh Postgres service, random
secrets generated per run (masked in the log), `db:reset`, build, API in the background,
Playwright (Chromium) then Postman. On failure the Playwright report, traces and API log are
uploaded as a build artifact for 7 days.

## At 1,000 clients

- **Tenant isolation tests** for every repository: done in Phase 10 for every endpoint
  (`tenant-isolation.int.test.ts`); keep it complete as modules are added.
- **Concurrency tests:** the load test's race scenario proves 30 takers of the last 5 units → exactly
  5 succeed. Keep it in CI against staging.
- **Load tests** against a staging environment with production-like data volumes; track p95
  latency per endpoint (handbook 11 §7).
- **E2E in parallel**: one database per worker (or a tenant per test) so the suite stays fast as
  it grows; visual-regression screenshots for key screens.
- **Contract tests for client integrations** (their systems call our API).
- **Canary / staged rollouts** — tests can't catch everything; release to a small % first.
- Test data **builders/factories** so hundreds of tests stay readable.

### Self-check

1. Why test inventory logic against a real database instead of mocking SQL?
2. How does a test simulate "the database hangs forever" without a real database?
3. Why does `pool.int.test.ts` show as skipped on this laptop, and what makes it run?
4. What kind of bug does `HealthResponseSchema.parse(res.body)` in an API test catch?
