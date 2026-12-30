# Phase 1 — Walking skeleton

- **Date:** 2026-12-27
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16.4 service)
- **Commits:** none yet (by decision)

---

## 1. Goal

A **walking skeleton** is the thinnest possible slice that runs through _every_ layer of the
final architecture, deployed the way the real thing will be:

```
React page → TanStack Query → fetch /api/v1/health → Vite proxy → Express middleware chain
→ controller → service → PostgreSQL pool → back up the chain → rendered on screen
```

It has almost no features, but all the hard plumbing is real and tested: configuration, logging,
request ids, security headers, rate limiting, the error format, the shared contract package,
the proxy, health checks, graceful shutdown, tests, Docker images and CI. Every later phase
adds features _into_ this skeleton instead of fighting infrastructure at the same time.

---

## 2. What changed

### `packages/shared` (`@wms/shared`)

| File             | Purpose                                                                                |
| ---------------- | -------------------------------------------------------------------------------------- |
| `src/errors.ts`  | `ErrorCode` constants, `ProblemDetailsSchema` (RFC 9457 + `code`/`requestId`/`errors`) |
| `src/health.ts`  | `HealthResponseSchema`, `LivenessResponseSchema`                                       |
| `src/index.ts`   | Public exports                                                                         |
| `package.json`   | Conditional exports: `development` → TS source, default → `dist/`                      |
| `tsconfig*.json` | Typecheck vs build configs                                                             |

### `apps/api` (`@wms/api`)

| File                                 | Purpose                                                         |
| ------------------------------------ | --------------------------------------------------------------- |
| `src/server.ts`                      | Entry: config → logger → pool → app → listen; graceful shutdown |
| `src/app.ts`                         | `createApp(deps)`: middleware order, routes, composition root   |
| `src/config/env.ts`                  | Zod env schema, fail fast, `.env` loading outside production    |
| `src/lib/logger.ts`                  | pino, ISO time, string levels, redaction, pretty in dev         |
| `src/lib/errors.ts`                  | `AppError` + 400/401/403/404/409/422/503 subclasses             |
| `src/lib/pg-errors.ts`               | SQLSTATE 23505/23503/23514 → 409                                |
| `src/lib/ids.ts`                     | UUIDv7                                                          |
| `src/db/pool.ts`                     | `pg` pool with timeouts, error listener, `pingDatabase`         |
| `src/middleware/http-logger.ts`      | Request id (reuse safe / generate) + access log                 |
| `src/middleware/security.ts`         | helmet, CORS allow-list, rate limit → 429 problem+json          |
| `src/middleware/validate.ts`         | Zod validation of params/query/body, all errors at once         |
| `src/middleware/not-found.ts`        | 404 `ROUTE_NOT_FOUND`                                           |
| `src/middleware/error-handler.ts`    | Normalise any error → problem+json; warn vs error logging       |
| `src/modules/health/*`               | routes → controller → service (first module)                    |
| `src/**/*.test.ts`, `src/test/*`     | 27 tests (25 run + 2 DB integration skipped until `.env`)       |
| `Dockerfile`                         | Multi-stage, `pnpm deploy`, non-root, healthcheck               |
| `vitest.config.ts`, `tsconfig*.json` | Test and build configuration                                    |

### `apps/web` (`@wms/web`)

| File                                      | Purpose                                                            |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `vite.config.ts`                          | React + Tailwind plugins, `/api` proxy → :3000                     |
| `index.html`, `src/main.tsx`, `index.css` | Entry, StrictMode, Tailwind                                        |
| `src/app/*`                               | Providers, QueryClient policy, router, layout, error boundary, 404 |
| `src/lib/api-client.ts`                   | `apiFetch` + `ApiError` (problem+json, network, contract)          |
| `src/features/system/*`                   | `useHealth` hook + status page                                     |
| `src/lib/api-client.test.ts`              | 5 tests                                                            |
| `Dockerfile`, `nginx.conf.template`       | Static build served by unprivileged nginx with `/api` proxy        |

### Repo root

| File                       | Change                                                              |
| -------------------------- | ------------------------------------------------------------------- |
| `package.json`             | `dev`, `dev:api`, `dev:web` scripts; React ESLint plugins           |
| `pnpm-workspace.yaml`      | `allowBuilds: esbuild` with justification; release-age policy note  |
| `tsconfig.base.json`       | `customConditions: ["development"]`                                 |
| `eslint.config.js`         | Web block: browser globals, Rules of Hooks, react-refresh           |
| `.dockerignore`            | New                                                                 |
| `docker-compose.yml`       | Added `api` and `web` services                                      |
| `.github/workflows/ci.yml` | New: quality job (Node 24 + Postgres 16 service) + Docker build job |
| `pnpm-lock.yaml`           | Rebuilt from a fresh, policy-compliant resolution                   |

### Docs

Handbook [04 Backend](../handbook/04-backend.md) (full), [06 Frontend](../handbook/06-frontend.md)
§1–6, [08 Testing](../handbook/08-testing.md), [09 Containers](../handbook/09-containers.md);
[ADR-0011](../adr/0011-dependency-supply-chain-policy.md); architecture, README, CHANGELOG updated.

---

## 3. Data flow walkthrough

### Happy path: the status page loads

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (React)
  participant Q as TanStack Query
  participant V as Vite dev server :5173
  participant A as Express API :3000
  participant S as HealthService
  participant P as PostgreSQL :5432

  B->>Q: StatusPage mounts → useHealth()
  Q->>V: GET /api/v1/health (same origin)
  V->>A: proxy → GET /api/v1/health
  A->>A: httpLogger: requestId = UUIDv7, X-Request-Id header
  A->>A: helmet → cors → json → rateLimit
  A->>S: controller.status → service.readiness()
  S->>P: SELECT 1 (timeout 2 s)
  P-->>S: ok (≈3 ms)
  S-->>A: { status: ok, checks.database: up }
  A-->>V: 200 JSON  (access log line: "GET /api/v1/health 200")
  V-->>Q: 200 JSON
  Q->>Q: HealthResponseSchema.parse() (shared contract)
  Q-->>B: data → render badges
  Note over Q: refetch every 10 s
```

### Failure paths (all observed live in the browser)

| Situation                    | What each layer does                                                                                      | What the user sees                                     |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| DB rejects login / is down   | Service catches, logs warn with full error, returns `down` (+ short reason in dev, `unavailable` in prod) | API Reachable, Database **Down**, Overall Degraded     |
| API process stopped          | Vite proxy can't connect → 5xx without problem body → `ApiError(NETWORK_ERROR)`                           | API **Unreachable**, Database "—" (unknown, not stale) |
| API comes back               | Next 10 s poll succeeds                                                                                   | Recovers automatically                                 |
| No `DATABASE_URL` at startup | `parseEnv` throws `ConfigError` → message to stderr → exit 1                                              | Developer sees exactly which variable is wrong         |
| Unknown URL `/api/v1/nope`   | `notFound` → errorHandler → 404 problem+json with `requestId`                                             | (API consumers) stable `ROUTE_NOT_FOUND` code          |

---

## 4. Key concepts introduced

- **Walking skeleton** — end-to-end first, features later.
- **Middleware pipeline & ordering** — [handbook 04 §3](../handbook/04-backend.md#3-the-request-pipeline-order-matters).
- **Layers + composition root + dependency injection by arguments** — 04 §2, §4.
- **Liveness vs readiness** — 04 §4.
- **Fail-fast typed configuration** — 04 §5.
- **Runtime validation with Zod; shared contracts** — 04 §6.
- **RFC 9457 problem+json, typed errors** — 04 §7.
- **Structured, correlated, redacted logging** — 04 §8.
- **Same-origin proxy** — [06 §2](../handbook/06-frontend.md#2-vite--dev-server-and-bundler).
- **Server state with TanStack Query; stale-data rule** — 06 §5.
- **Multi-stage images, `pnpm deploy`** — [09 §2](../handbook/09-containers.md).
- **Supply-chain policy** — [ADR-0011](../adr/0011-dependency-supply-chain-policy.md).

---

## 5. Why this design & how it scales

| Choice                                   | Alternative                       | Why ours                                                          |
| ---------------------------------------- | --------------------------------- | ----------------------------------------------------------------- |
| `createApp(deps)` + separate `server.ts` | App creates its own pool          | In-memory tests with fakes; one place for real wiring             |
| Shared Zod contracts                     | Hand-written duplicate types      | Browser and API can't drift; responses validated on both sides    |
| Conditional exports for `@wms/shared`    | Build shared before every dev run | Instant edits in dev; compiled output in prod                     |
| One error handler                        | `res.status()` in each handler    | Consistent format; no leaks; one place to change                  |
| pino JSON to stdout                      | Text logs / log files             | Searchable, cheap, platform-native                                |
| `/api/v1/health` always 200              | Return 503 to the browser too     | Lets the page show _which_ dependency is down                     |
| Public health hides DB detail in prod    | Return the raw driver message     | Driver messages can reveal user names/hosts (found while testing) |

**At 1,000 clients:** the skeleton already has the properties scale needs — stateless process,
health probes for load balancers, request ids for tracing, rate limiting hooks, graceful
shutdown for rolling deploys, container images. See each chapter's "At 1,000 clients".

---

## 6. How to run & verify

### One-time: database role and `.env` (you do this; Claude never handles the password)

1. In **pgAdmin** (connected as `postgres`): create Login/Group Role **`wms_app`** with a strong
   password and "Can login". Create databases **`wms_dev`** and **`wms_test`** with owner `wms_app`.
2. Copy the template and fill in the password in both URLs:

```powershell
Copy-Item apps\api\.env.example apps\api\.env
```

```powershell
notepad apps\api\.env
```

### Run

```powershell
pnpm dev
```

Open http://localhost:5173 → expected: Web app Running, API Reachable, Database **Up · N ms**,
Overall OK.

### Verify pieces individually

```powershell
pnpm check
```

Expected: Prettier OK, ESLint silent, 3 typechecks pass, tests: shared 2, web 5, api 25
(+ **2 DB integration tests now run instead of skipping**, once `.env` has `DATABASE_URL_TEST`).

```powershell
curl.exe -i http://localhost:3000/health/ready
```

Expected: `HTTP/1.1 200 OK`, `X-Request-Id: …`, JSON with `"database":{"status":"up",...}`.

```powershell
curl.exe -s http://localhost:3000/api/v1/nope
```

Expected: problem+json with `"code":"ROUTE_NOT_FOUND"` and a `requestId`.

**Fail-fast check:** temporarily rename `apps\api\.env` and run `pnpm dev:api` → it exits with
`DATABASE_URL: Invalid input…`. Rename it back.

### Results on 2026-12-27 (before `.env` existed)

- `pnpm check`: all green — 32 tests passed, 2 skipped (DB integration).
- `pnpm build`: shared, api, web built (web bundle 437 kB / 134 kB gzip).
- `pnpm deploy --prod` bundle ran with `node dist/server.js` in production mode: live 200,
  ready 503 (dummy DB), 404 problem+json — and revealed the DB-detail leak, now fixed and tested.
- Browser: status page through the Vite proxy; DB Down (role not yet created — Postgres answered
  "password authentication failed"); API stop → Unreachable; restart → recovered.
- Dockerfiles / compose / CI: written, **not run** (no container runtime here; CI runs after
  first push). Verified in Phase 0b.

---

## 7. Common mistakes & debugging

| Symptom                                                      | Cause                                     | Fix                                                                    |
| ------------------------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------------------- |
| API exits: `DATABASE_URL: Invalid input`                     | No `apps/api/.env`, or wrong folder       | Create it (§6); scripts run from `apps/api`                            |
| Status page: Database Down, `password authentication failed` | Role/password mismatch                    | Fix the password in `.env` or the role in pgAdmin                      |
| Database Down, `database "wms_dev" does not exist`           | DB not created                            | Create `wms_dev` / `wms_test` owned by `wms_app`                       |
| API Unreachable                                              | API not running / crashed                 | Check the `pnpm dev` output for `[api]` errors                         |
| `port 3000 is already in use`                                | Old API still running                     | Stop it (Ctrl+C in its terminal) or change `PORT`                      |
| One cancelled `/api/v1/health` in DevTools (dev only)        | React StrictMode double-mount             | Expected                                                               |
| `ERR_PNPM_IGNORED_BUILDS` on install                         | A new dependency wants an install script  | Review it; if justified add to `allowBuilds` with a comment (ADR-0011) |
| `…within the minimumReleaseAge cutoff` on install            | Requested a version published < 1 day ago | Use the previous version; don't add exclusions (ADR-0011)              |
| `Cannot find module '@wms/shared'` when running `node dist`  | Shared not built                          | `pnpm build` (builds shared first)                                     |
| Typecheck error in web about `vite/client`                   | Dependencies not installed                | `pnpm install`                                                         |

---

## 8. Self-check questions

1. Draw the path of `GET /api/v1/health` from the click to the screen, naming each file it passes.
2. Why is `/health/ready` 503 but `/api/v1/health` 200 when the database is down?
3. What did testing the production bundle reveal, and why does it matter for a public endpoint?
4. Why does `@wms/shared` export TypeScript source in development but `dist/` in production?
5. When the API is down, why must the page not keep showing the last database status?
6. pnpm refused `@tanstack/react-query@5.108.11`. What attack does that protect against?

---

## 9. What's next

**Your action:** create `wms_app`, `wms_dev`, `wms_test` and `apps/api/.env` (§6), then run
`pnpm dev` and `pnpm check` — the status page should be all green and the 2 DB tests should run.

**Phase 2 — schema, auth, RBAC, DB scripts:**

- Drizzle ORM + drizzle-kit; first migrations: organizations, users, memberships,
  refresh_tokens, audit_log, idempotency_keys; `withTx` transaction helper.
- `db:migrate`, `db:seed`, `seed:demo`, `seed:reset` scripts; test DB reset between tests.
- Auth: argon2id, login/refresh/logout/me, access JWT + rotating refresh cookie with reuse
  detection; `authenticate`, tenant scope, `requirePermission` middleware; stricter login rate limit.
- Web: login page, auth provider, silent refresh, protected routes, React Hook Form + shared schemas.
- Handbook 03 (database) and 05 (auth & RBAC) written in full.
