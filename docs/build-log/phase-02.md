# Phase 2 — Schema, migrations, auth, RBAC

- **Date:** 2026-12-27
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16 service)
- **Commits:** none yet (by decision)

---

## 1. Goal

Give the walking skeleton a **real database schema** and **real security**:

- tables for tenants, users, memberships, sessions, audit and idempotency, created by
  versioned migrations that rebuild any database from zero;
- sign-in with argon2id passwords, a 15-minute access token, a rotating refresh cookie with
  theft (reuse) detection, sign-out;
- permission-based RBAC and tenant isolation enforced on the server;
- a login page, session restore on reload, silent token refresh and protected routes in React.

Every feature phase from now on (master data, inventory, inbound…) plugs into this: a new
table goes into the schema + a migration, a new endpoint declares its permission, and its
repository filters by the `orgId` from the token.

---

## 2. What changed

### `packages/shared`

| File               | Purpose                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `src/rbac.ts`      | `Role`, `Permission`, `ROLE_PERMISSIONS`, `roleHasPermission` (ADR-0012)                      |
| `src/auth.ts`      | `LoginRequestSchema` (used by the API **and** the login form), session/auth/me/member schemas |
| `src/errors.ts`    | New codes: `INVALID_CREDENTIALS`, `TOKEN_EXPIRED`, `SESSION_EXPIRED`, `ORGANIZATION_REQUIRED` |
| `src/rbac.test.ts` | Role nesting, key permission rules, email normalisation                                       |

### `apps/api` — database

| File                                           | Purpose                                                 |
| ---------------------------------------------- | ------------------------------------------------------- |
| `drizzle.config.ts`                            | drizzle-kit: schema path, output folder (dev tool only) |
| `src/db/schema/columns.ts`                     | `id()` UUIDv7, `createdAt()`, `updatedAt()` helpers     |
| `src/db/schema/identity.ts`                    | organizations, users, memberships, refresh_tokens       |
| `src/db/schema/platform.ts`                    | audit_log, idempotency_keys                             |
| `drizzle/0000_init_identity_platform.sql`      | Generated DDL (6 tables, FKs, checks, indexes)          |
| `drizzle/0001_audit_log_append_only.sql`       | Hand-written trigger: audit_log rejects UPDATE/DELETE   |
| `src/db/client.ts`                             | `createDb`, `Db`/`Tx`/`DbExecutor` types, `withTx`      |
| `src/db/migrate.ts`                            | `runMigrations` with an advisory lock                   |
| `src/db/reset.ts`                              | Drop schemas + re-migrate (dev and tests)               |
| `src/db/seed/base-seed.ts`, `seed-password.ts` | Demo org ACME + 4 users (password from env), idempotent |
| `src/cli/{run-cli,migrate,seed,reset}.ts`      | CLI harness + scripts; reset has production/name guards |

### `apps/api` — auth, RBAC, tenancy

| File                                    | Purpose                                                                                                |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `src/modules/auth/password.ts`          | argon2id hash/verify, timing equalisation                                                              |
| `src/modules/auth/tokens.ts`            | Sign/verify JWT (jose, HS256 pinned), refresh token generate/hash                                      |
| `src/modules/auth/auth.repository.ts`   | SQL for users, memberships, refresh tokens (`FOR UPDATE`)                                              |
| `src/modules/auth/auth.service.ts`      | login / refresh (rotation + reuse detection) / logout / me                                             |
| `src/modules/auth/auth.controller.ts`   | Cookie handling (`wms_rt`, httpOnly, SameSite=Strict, path-scoped)                                     |
| `src/modules/auth/auth.routes.ts`       | `/auth/login` (rate limited, validated), `/refresh`, `/logout`, `/me`                                  |
| `src/modules/audit/audit.repository.ts` | `recordAudit(exec, ctx, entry)` — same transaction as the change                                       |
| `src/modules/org/*`                     | `GET /org/members` (needs `users:read`, scoped by token orgId)                                         |
| `src/middleware/authenticate.ts`        | Bearer JWT → `res.locals.auth`; logger gains userId/orgId                                              |
| `src/middleware/require-permission.ts`  | 403 unless all listed permissions are held                                                             |
| `src/middleware/security.ts`            | + `loginRateLimit` (failures per IP+email per 15 min)                                                  |
| `src/lib/request-context.ts`            | HTTP-free context passed to services (requestId, ip, log, auth)                                        |
| `src/lib/errors.ts`, `error-handler.ts` | `headers` option (e.g. `WWW-Authenticate`), custom 401 codes                                           |
| `src/lib/pg-errors.ts`                  | Walks the `cause` chain (Drizzle wraps pg errors) — bug fix                                            |
| `src/middleware/http-logger.ts`         | **Bug fix:** `requestId` on every log line; userId/orgId on access lines                               |
| `src/config/env.ts`                     | `JWT_ACCESS_SECRET` (≥32, no placeholder), TTLs, login limit, `COOKIE_SECURE`; `loadDbConfig` for CLIs |
| `src/app.ts`, `src/server.ts`           | Wire db, tokens, auth + org modules; auth guard per protected mount                                    |

### `apps/api` — tests

| File                                          | Covers                                                                                                                                                            |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/test/global-setup.ts`                    | Once per run: wipe + migrate `wms_test`                                                                                                                           |
| `src/test/integration.ts`                     | Real-DB app builder, `truncateAll`, `createOrgWithUsers` fixtures                                                                                                 |
| `src/modules/auth/auth.int.test.ts`           | 16 real-DB tests: login, generic errors, validation, org selection, rate limit, rotation, reuse, expiry, deactivation, logout, RBAC, tenancy, append-only trigger |
| `src/modules/auth/auth.test.ts`               | Tokens (expiry, wrong key, `alg:none`, bad role), argon2, guards                                                                                                  |
| `src/middleware/http-logger.test.ts`          | requestId + userId/orgId in captured logs; token never logged                                                                                                     |
| `src/config/env.test.ts`, `pg-errors.test.ts` | New config rules; wrapped pg errors                                                                                                                               |

### `apps/web`

| File                                        | Purpose                                                                     |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| `src/lib/session-store.ts`                  | Session state outside React (memory-only access token)                      |
| `src/lib/api-client.ts`                     | Bearer header, silent refresh on `TOKEN_EXPIRED`, single-flight + Web Locks |
| `src/features/auth/use-auth.ts`             | `useAuth()` (useSyncExternalStore), `signIn`, `signOut`, `can()`            |
| `src/features/auth/auth-provider.tsx`       | Session bootstrap on load; clears query cache on sign-out                   |
| `src/features/auth/require-auth.tsx`        | `RequireAuth` layout route, `RequirePermission`                             |
| `src/features/auth/login-page.tsx`          | React Hook Form + `zodResolver(LoginRequestSchema)`; server error mapping   |
| `src/features/auth/return-to.ts`            | Open-redirect guard                                                         |
| `src/features/home/home-page.tsx`           | Signed-in landing: role + permissions                                       |
| `src/features/org/members-page.tsx`         | Members table (permission-gated)                                            |
| `src/components/ui/{button,text-field}.tsx` | Accessible primitives (shadcn/ui arrives in Phase 3)                        |
| `src/app/{router,app,root-layout}.tsx`      | Public vs protected routes, AuthProvider, header with user menu             |

### Repo root & infra

| File                                    | Change                                                       |
| --------------------------------------- | ------------------------------------------------------------ |
| `package.json`                          | `db:generate`, `db:migrate`, `db:seed`, `db:reset` shortcuts |
| `apps/api/package.json`                 | db scripts, `files: [dist, drizzle]`, new deps               |
| `apps/api/Dockerfile`                   | Copies `drizzle/` into the runtime image                     |
| `docker-compose.yml`                    | One-shot `migrate` service before `api`; `JWT_ACCESS_SECRET` |
| `.env.example`, `apps/api/.env.example` | New variables with generation instructions                   |
| `.prettierignore`                       | Ignore generated `apps/api/drizzle/meta`                     |

New dependencies: `drizzle-orm`, `drizzle-kit` (dev), `@node-rs/argon2`, `jose`,
`cookie-parser`, `react-hook-form`, `@hookform/resolvers`. All passed the supply-chain policy
with no exclusions; `@node-rs/argon2` needs no install script (prebuilt binary packages).

### Docs

Handbook [03](../handbook/03-database.md) and [05](../handbook/05-auth-rbac.md) written in full;
[ADR-0012](../adr/0012-rbac-roles-as-permission-bundles.md); updates to architecture, glossary,
demo script, chapters 04/06/08/09, READMEs, CHANGELOG.

---

## 3. Data flow walkthrough

### Sign-in

```mermaid
sequenceDiagram
  participant F as Login form (RHF + zod)
  participant C as api-client
  participant E as Express
  participant S as auth.service
  participant D as PostgreSQL
  F->>F: validate with LoginRequestSchema (same as server)
  F->>C: signIn({email, password})
  C->>E: POST /api/v1/auth/login
  E->>E: loginRateLimit (IP+email) · validate(body) with the same schema
  E->>S: login(input, ctx)
  S->>D: SELECT user WHERE lower(email)=lower($1)
  S->>S: argon2id verify (~30 ms, off main thread)
  S->>D: memberships ⋈ organizations (choose org)
  S->>D: BEGIN · INSERT refresh_token(hash) · UPDATE last_login_at · INSERT audit_log · COMMIT
  S->>S: sign access JWT {sub, org, role, sid}
  E-->>C: 200 {session, accessToken, expiresIn} + Set-Cookie wms_rt (httpOnly, Strict, /api/v1/auth)
  C->>C: sessionStore = authenticated (token in memory)
  C-->>F: navigate(returnTo)
```

### A protected call, with expiry in the middle

```
React useQuery → apiFetch('/org/members') → Authorization: Bearer <jwt>
  → Express: authenticate (verify JWT, no DB) → requirePermission(users:read)
  → org service → SELECT … WHERE org_id = <from token> → 200 JSON
If the JWT expired: 401 TOKEN_EXPIRED → refreshAccessToken() (single-flight, Web Lock)
  → POST /auth/refresh (cookie) → rotate in a transaction → new JWT → retry original → 200
```

### Page reload

Memory is wiped → `AuthProvider` calls `POST /auth/refresh` once → cookie valid → session
restored without a password. Cookie missing/expired/revoked → anonymous → `RequireAuth`
redirects to `/login?returnTo=<page>`.

### Theft (reuse) detection

See [handbook 05 §5](../handbook/05-auth-rbac.md#5-refresh-rotation--reuse-detection): a rotated
token presented again revokes the whole family, writes an audit row (committed **before** the
401 is thrown), and both copies stop working.

---

## 4. Key concepts introduced

| Concept                                                           | Where to read                                                                     |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Tables, PK/FK, indexes, constraints                               | [03 §1](../handbook/03-database.md#1-relational-databases-in-one-page)            |
| ORM, schema-as-code, typed queries                                | [03 §4](../handbook/03-database.md#4-drizzle-orm-schema-in-typescript)            |
| Migrations, advisory lock, idempotent seeds                       | [03 §5](../handbook/03-database.md#5-migrations-with-drizzle-kit)                 |
| Transactions, ACID, `FOR UPDATE`, the rollback trap               | [03 §7](../handbook/03-database.md#7-transactions--acid)                          |
| Password hashing, salts, argon2id                                 | [05 §2](../handbook/05-auth-rbac.md#2-password-storage)                           |
| JWT, signatures, `alg:none`                                       | [05 §3](../handbook/05-auth-rbac.md#3-jwt-anatomy)                                |
| httpOnly / SameSite cookies, XSS, CSRF                            | [05 §4, §7](../handbook/05-auth-rbac.md#4-our-token-design-adr-0004)              |
| Refresh rotation, families, reuse detection                       | [05 §5](../handbook/05-auth-rbac.md#5-refresh-rotation--reuse-detection)          |
| Permission-based RBAC                                             | [05 §8](../handbook/05-auth-rbac.md#8-rbac-roles--permissions-adr-0012), ADR-0012 |
| Tenant scope from the token                                       | [05 §9](../handbook/05-auth-rbac.md#9-tenant-scope), ADR-0006                     |
| External store + `useSyncExternalStore`, single-flight, Web Locks | [06 §7](../handbook/06-frontend.md#7-auth-in-the-browser-phase-2)                 |
| Integration tests on a real DB                                    | [08](../handbook/08-testing.md)                                                   |

---

## 5. Why this design & how it scales

- **Stateless access tokens** mean adding API instances needs no shared session store; only
  the refresh endpoint touches the database, once per 15 minutes per active user. At 1,000
  clients × 50 users that's ~55 refreshes/second at peak — trivial for Postgres.
- **Users global, memberships per tenant** supports consultants/3PL staff working for several
  clients and later SSO, without data duplication.
- **Repositories take a `DbExecutor`**, so services compose multi-step transactions (Phase 4
  stock posting) from the same small functions.
- **Audit in the same transaction** as the change: there can never be an unaudited change or
  an audit row for a change that didn't happen.
- **Migrations by our own runner** work in the slim production image and in CI; the advisory
  lock makes concurrent deploys safe.
- See "At 1,000 clients" in [03 §11](../handbook/03-database.md#11-at-1000-clients) and
  [05 §10](../handbook/05-auth-rbac.md#10-at-1000-clients): pooling, RLS, partitioning, SSO,
  MFA, key rotation, custom roles.

---

## 6. How to run & verify

### One-time: update your `apps/api/.env` (you do this; never paste secrets in chat)

`apps/api/.env.example` gained new variables. Open your `apps/api/.env` and:

1. **`JWT_ACCESS_SECRET`** — generate a value and paste it after `=`:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   ```
2. **`SEED_USER_PASSWORD=`** — add this line with a demo password of your choice
   (≥ 12 characters, not a real password you use anywhere).
3. Optional lines (defaults shown): `ACCESS_TOKEN_TTL=15m`, `REFRESH_TOKEN_TTL_DAYS=7`,
   `LOGIN_RATE_LIMIT_PER_15_MIN=10`.

Then build the database from zero and seed it with **your** password:

```powershell
pnpm db:reset
```

### Run

```powershell
pnpm dev
```

Open http://localhost:5173 → redirected to sign-in. Users (password = your `SEED_USER_PASSWORD`):

| Email                       | Role     | Try                                           |
| --------------------------- | -------- | --------------------------------------------- |
| `admin@acme.example.com`    | admin    | Members page visible, all permissions         |
| `manager@acme.example.com`  | manager  | Members page visible                          |
| `operator@acme.example.com` | operator | No Members link; `/members` shows "No access" |
| `viewer@acme.example.com`   | viewer   | Read-only permissions                         |

### Verify pieces individually

```powershell
pnpm check                     # format, lint, typecheck, 81 tests (incl. 16 real-DB auth tests)
pnpm --filter @wms/api exec drizzle-kit check     # migrations consistent with snapshots
pnpm db:migrate                # "migrations up to date" (idempotent)
pnpm db:seed                   # usersCreated: 0 on second run (idempotent)
```

In pgAdmin (read-only looking): `wms_dev` → Schemas → public → Tables: six tables; `drizzle` →
`__drizzle_migrations`: 2 rows. `SELECT action, created_at FROM audit_log ORDER BY created_at;`
shows your sign-ins.

### Results on 2026-12-27

- `pnpm check`: exit 0 — shared 7, web 14, api **60** tests (all DB tests ran against `wms_test`).
- `pnpm build` ok; `pnpm deploy --prod` bundle contains `dist/` **and** `drizzle/`.
- `db:migrate` applied 2 migrations to `wms_dev`; `db:seed` created 4 users, second run 0.
- Browser (separate test stack on :3001/:5174 with throwaway secrets, not your `.env`):
  anonymous `/members` → `/login?returnTo=%2Fmembers`; empty submit → inline errors, no
  request; wrong password → generic message; viewer → returned to `/members` → "No access";
  reload → session restored with exactly **one** `/auth/refresh`; `document.cookie` can't see
  `wms_rt`; localStorage/sessionStorage empty; sign-out → manager sign-in → members table.
- Database after the run: viewer family `rotated` → `logout`; manager family active; audit log
  `login.failed (wrong_password)`, `login.succeeded`, `logout`, `login.succeeded`.
- Log scan: no password, cookie value or JWT in 123 log lines.
- **Your** running `pnpm dev` API stopped itself on the code change because your `.env` still
  had the placeholder JWT secret — the fail-fast check working as designed. Fixed by step 1 above.

---

## 7. Common mistakes & debugging

| Symptom                                                         | Cause / fix                                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| API exits: `JWT_ACCESS_SECRET: still has the placeholder value` | Generate a secret (step 1 above)                                                               |
| `db:seed` fails: `SEED_USER_PASSWORD must be set`               | Add it to `apps/api/.env` (≥ 12 chars)                                                         |
| `db:reset` refuses: `doesn't look disposable`                   | Database not named `*_dev/_test/_local`; add `--force` only if you're sure                     |
| Sign-in works, reload logs you out                              | Cookie not sent: open the app via the proxy (`:5173`), not the API port directly               |
| Every tab logs out at once after a while                        | Expected after reuse detection (copied cookie). Otherwise check clocks/TTL settings            |
| 401 `TOKEN_EXPIRED` loops                                       | Refresh failing — check `/auth/refresh` in the Network tab and API logs (search the requestId) |
| `new encoding (UTF8) is incompatible … (WIN1252)`               | Create DBs from `template0` ([03 §3](../handbook/03-database.md#3-our-local-setup))            |
| Unique-violation returns 500                                    | Fixed: `translatePgError` now unwraps Drizzle's wrapper (`cause`)                              |
| Can't find a request in the logs                                | Fixed: every line now has `requestId`; search for the id in the error body                     |
| `drizzle-kit generate` produced drop+add for a rename           | drizzle-kit asks interactively about renames; read the SQL before applying                     |
| Changing schema in pgAdmin                                      | Don't. It exists on one machine only. Change `src/db/schema` + generate                        |

---

## 8. Self-check questions

1. Why is the access token kept in memory instead of localStorage, and what makes a page
   reload still work?
2. Why do we hash refresh tokens with SHA-256 but passwords with argon2id?
3. A stolen refresh token is used after the real user refreshed. Walk through exactly what the
   server does and why both copies stop working.
4. Why does the reuse-detection code return an outcome from the transaction instead of throwing
   inside it?
5. Where does `orgId` come from on `GET /org/members`, and why must it never come from the URL?
6. What's the difference between `requirePermission` on the API and `can()` in React? Which
   one is security?
7. Two browser tabs refresh at the same moment. What would go wrong without the Web Lock?
8. Why do migrations run with an advisory lock, and why not with drizzle-kit in production?
9. What does `SameSite=Strict` protect against, and why does the same-origin proxy make it possible?
10. Why is the login rate limit keyed on IP **and** email?

---

## 9. What's next

**Phase 3 — Master data**: warehouses, locations (with QUARANTINE / STAGING / DOCK types),
items/SKUs, suppliers, customers; CSV import; code lookup endpoint behind the "Scan or enter"
`CodeInput` component with QR support; shadcn/ui + TanStack Table for list screens; each table
`org_id`-scoped with `UNIQUE (org_id, code)`, each endpoint with its permission.
