# WMS — Tech Stack Deep Dive (for beginners)

> **Who this is for:** someone new to web development who wants to understand **every tool** in
> this project: what it is in simple words, **where** it lives in our folders, and **why** we
> chose it. Read top to bottom the first time; later use the contents as a reference.
>
> Versions are the ones in our `package.json` files on 2026-12-29. For deeper chapters see
> [docs/handbook/](docs/handbook/README.md); for decisions see [docs/adr/](docs/adr/README.md).

---

## Contents

1. [The 60-second mental model](#1-the-60-second-mental-model)
2. [How the repository is organised](#2-how-the-repository-is-organised)
3. [Languages: JavaScript and TypeScript](#3-languages-javascript-and-typescript)
4. [Runtime and package management: Node.js, pnpm, workspaces](#4-runtime-and-package-management-nodejs-pnpm-workspaces)
5. [The shared package: Zod contracts](#5-the-shared-package-zod-contracts)
6. [Backend (`apps/api`)](#6-backend-appsapi)
7. [Database: PostgreSQL, pg, Drizzle ORM, drizzle-kit](#7-database-postgresql-pg-drizzle-orm-drizzle-kit)
8. [Security libraries: argon2, jose, cookies, helmet, cors, rate limiting](#8-security-libraries-argon2-jose-cookies-helmet-cors-rate-limiting)
9. [Logging: pino](#9-logging-pino)
10. [Frontend (`apps/web`)](#10-frontend-appsweb)
11. [Styling and UI components](#11-styling-and-ui-components)
12. [Forms, notifications, icons, QR](#12-forms-notifications-icons-qr)
13. [Testing tools](#13-testing-tools)
14. [Code quality tools: ESLint, Prettier, TypeScript compiler](#14-code-quality-tools-eslint-prettier-typescript-compiler)
15. [Containers and CI: Docker/Podman, nginx, GitHub Actions](#15-containers-and-ci-dockerpodman-nginx-github-actions)
16. [Our own scripts](#16-our-own-scripts)
17. [Browser features we rely on (no library)](#17-browser-features-we-rely-on-no-library)
18. [Things we deliberately did NOT use](#18-things-we-deliberately-did-not-use)
19. [Every package at a glance](#19-every-package-at-a-glance)
20. [How it all scales from 1–2 clients to 1,000](#20-how-it-all-scales-from-12-clients-to-1000)
21. [Glossary of beginner terms](#21-glossary-of-beginner-terms)

---

## 1. The 60-second mental model

A web application has three main parts, like a restaurant:

| Restaurant                                | Web app                                                          | In our project                          |
| ----------------------------------------- | ---------------------------------------------------------------- | --------------------------------------- |
| Dining room, menu, waiter                 | **Frontend** (what runs in the browser)                          | `apps/web`: React + Vite                |
| Kitchen                                   | **Backend / API** (a program on a server that applies the rules) | `apps/api`: Node.js + Express           |
| Pantry / store room                       | **Database** (where data is kept safely)                         | PostgreSQL, reached through Drizzle ORM |
| The order slip format both sides agree on | **Contract**                                                     | `packages/shared`: Zod schemas          |

```
 ┌──────────────── Browser ────────────────┐        ┌──────────── Server ────────────┐      ┌─────────────┐
 │ React components (screens)              │  HTTP  │ Express (routes + middleware)  │ SQL  │ PostgreSQL  │
 │ TanStack Query (fetch + cache)          │ ─────▶ │ Services (business rules)      │ ───▶ │ tables,     │
 │ apiFetch (adds token, checks answers)   │ ◀───── │ Repositories (Drizzle queries) │ ◀─── │ locks,      │
 │ Tailwind (looks) · Zod (validation)     │  JSON  │ Zod (validation) · pino (logs) │ rows │ constraints │
 └─────────────────────────────────────────┘        └────────────────────────────────┘      └─────────────┘
                  ▲ both use the same Zod schemas from packages/shared ▲
```

Everything is written in **TypeScript**, so the same language (and the same type definitions)
is used in the browser, on the server and in the contract between them.

## 2. How the repository is organised

```
wms-demo/
├─ apps/
│  ├─ api/                 @wms/api   the backend (Express)
│  │  ├─ src/
│  │  │  ├─ server.ts      starts the HTTP server, graceful shutdown
│  │  │  ├─ app.ts         builds the Express app: middleware order + all modules
│  │  │  ├─ config/env.ts  reads and validates environment variables (Zod)
│  │  │  ├─ db/            pool, Drizzle client, schema (tables), migrations, seeds, reset
│  │  │  ├─ lib/           shared helpers: errors, logger, transactions, idempotency, keyset paging…
│  │  │  ├─ middleware/    authenticate, permissions, validation, idempotency, security, errors
│  │  │  ├─ modules/       one folder per business area (auth, inventory, inbound, outbound, …)
│  │  │  ├─ cli/           commands: migrate, seed, reset, seed-volume
│  │  │  └─ test/          test helpers (real Postgres)
│  │  ├─ drizzle/          generated SQL migration files
│  │  └─ seed-data/        CSV files for the demo company
│  └─ web/                 @wms/web   the frontend (React)
│     ├─ src/
│     │  ├─ main.tsx       entry point: mounts React into index.html
│     │  ├─ app/           App root, router, layouts, query client, error page, a11y helpers
│     │  ├─ features/      one folder per screen area (auth, dashboard, inbound, tasks, ops, …)
│     │  ├─ components/ui/ reusable UI pieces (Button, Dialog, DataTable, ErrorPanel…)
│     │  └─ lib/           api client, session store, error text/reporting, utils
│     ├─ e2e/              Playwright browser tests
│     ├─ security-headers.ts, nginx*.conf, Dockerfile   production serving
│     └─ vite.config.ts, playwright.config.ts
├─ packages/
│  └─ shared/              @wms/shared  Zod schemas, permissions, error codes used by BOTH apps
├─ postman/                API contract tests (Postman CLI)
├─ scripts/                security checks, load test
├─ docs/                   architecture, ADRs, handbook, build logs
├─ .github/workflows/ci.yml   automatic checks on every push
├─ package.json            root scripts (pnpm dev, check, build…) and shared dev tools
├─ pnpm-workspace.yaml     tells pnpm the three packages belong together
└─ tsconfig.base.json      TypeScript settings every package extends
```

**Why one repository for everything (a _monorepo_)?** The web app and the API share the same
data shapes. If they live together, changing a field updates both in one commit and the compiler
shows every place that must change. See [ADR-0001](docs/adr/0001-pnpm-monorepo.md).

## 3. Languages: JavaScript and TypeScript

### JavaScript

**What:** the programming language every web browser understands. Node.js lets it run on
servers too.

### TypeScript (`typescript` ~6.0)

**What, simply:** JavaScript plus **types**. You write what kind of value each thing is
(`qty: number`, `status: 'OPEN' | 'CLOSED'`), and the compiler checks your whole program
**before** it runs. Then it turns into plain JavaScript.

**Example from our code** (`apps/api/src/modules/inventory/inventory.posting.ts`):

```ts
export interface PostLine {
  locationId: string;
  itemId: string;
  qtyDelta: number; // + into the bin, − out of it
}
```

If someone writes `qtyDelta: "5"` (text instead of a number), the editor underlines it
immediately.

**Where:** every `.ts` / `.tsx` file. Settings in `tsconfig.base.json`, which turns on strict
options such as:

- `strict`: no "maybe undefined" values used by accident;
- `noUncheckedIndexedAccess`: `list[0]` might not exist, so you must check;
- `exactOptionalPropertyTypes`: "optional" really means "may be absent", not "may be undefined".

**Why it helps this project:** a WMS has many states and quantities. Types catch "I passed the
order id where the item id was expected" before a client ever sees it. `pnpm typecheck` runs it
for all packages; CI refuses changes that don't compile.

**TSX:** `.tsx` files are TypeScript that may contain JSX (HTML-like markup for React, §10).

## 4. Runtime and package management: Node.js, pnpm, workspaces

### Node.js (24 in production; 23.6 on this laptop is allowed)

**What:** a program that runs JavaScript **outside** the browser, on a server or your laptop. It
is very good at handling many network requests at once because it never waits idly: while one
request waits for the database, it serves others (the _event loop_).

**Where:** runs the API (`apps/api/src/server.ts`), all build tools, tests and scripts. The
version is pinned in `.nvmrc` and `package.json` (`engines`). See
[ADR-0010](docs/adr/0010-node-and-pnpm-versions.md).

**Why:** one language front and back; huge ecosystem; excellent for I/O-heavy APIs like ours
(mostly "read/write database, return JSON").

### pnpm (12.31, pinned in `packageManager`)

**What:** the tool that downloads libraries ("packages") from the npm registry and installs them
into `node_modules`. Like an app store for code.

**Where:** `package.json` files list what each package needs; `pnpm-lock.yaml` records the
**exact** version of every library (and their libraries), so every machine installs the same
thing. `.npmrc` holds settings.

**Why pnpm instead of npm:** faster, saves disk space (one copy of each version shared by all
projects), strict (a package can only use libraries it declares), and good monorepo support.

**Supply-chain safety** ([ADR-0011](docs/adr/0011-dependency-supply-chain-policy.md)): new
versions must be a few days old before we install them (most malicious packages are caught in
that window), and install scripts may run only for packages on an allow-list (`esbuild`).

### Workspaces (`pnpm-workspace.yaml`)

**What:** lets one repository contain several packages that depend on each other. `apps/api`
and `apps/web` depend on `"@wms/shared": "workspace:*"`, which means "use the local folder, not a
download".

**Useful commands:**

| Command                       | What it does                                |
| ----------------------------- | ------------------------------------------- |
| `pnpm install`                | install everything for all packages         |
| `pnpm dev`                    | start API + web together (watch mode)       |
| `pnpm check`                  | format check + lint + typecheck + all tests |
| `pnpm build`                  | production build of every package           |
| `pnpm --filter @wms/api test` | run one package's script                    |

### tsx (`tsx` 4.23, dev only)

**What:** runs TypeScript files directly without a separate build step, and restarts on change
(`tsx watch`). **Where:** `apps/api/package.json` scripts `dev`, `db:migrate`, `db:seed`,
`db:reset`. **Why:** fast feedback while developing. In production we compile with `tsc` and run
plain `node dist/server.js`.

## 5. The shared package: Zod contracts

### Zod (`zod` 4.6) — used in all three packages

**What, simply:** a way to describe the **shape** of data once, and get two things from it:

1. a **runtime check** ("is this incoming JSON really a valid receipt?"), and
2. a **TypeScript type** for free.

**Example** (`packages/shared/src/inbound.ts`, simplified):

```ts
export const ReceiveSchema = z.object({
  itemId: z.uuid('Choose an item'),
  qty: z.number().int('Whole units only').min(1),
  condition: z.enum(['GOOD', 'DAMAGED']),
  note: NoteSchema.default(null),
});
export type Receive = z.infer<typeof ReceiveSchema>; // the TypeScript type, derived
```

**Where it's used:**

| Place                                   | Use                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `packages/shared/src/*.ts`              | All request and response schemas, enums (statuses, reasons), permissions, error codes                  |
| `apps/api/src/middleware/validate.ts`   | Every request's body, query and params are checked before the handler runs → 400 with per-field errors |
| `apps/api/src/config/env.ts`            | Environment variables are validated at start-up (the API refuses to start with a bad config)           |
| `apps/web/src/lib/api-client.ts`        | Every API **response** is checked against the shared schema (`INVALID_RESPONSE` if not)                |
| `apps/web` forms (with React Hook Form) | The same schema shows errors under each field before sending                                           |

**Why it helps:** the browser and the server can never silently disagree about a field. Rename
`trackingNo` in the shared schema and both apps fail to compile until updated.

**What's inside `packages/shared/src`:**

| File                                                        | Contents                                                                           |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `auth.ts`                                                   | login request, session, auth response, members                                     |
| `rbac.ts`                                                   | the `Permission` list and the role → permissions map (single source of truth)      |
| `errors.ts`                                                 | stable error codes (`INSUFFICIENT_STOCK`, `TOKEN_EXPIRED`, …), problem+json schema |
| `pagination.ts`                                             | the `{ data, page: { limit, nextCursor } }` list envelope                          |
| `master-data.ts`, `imports.ts`, `lookup.ts`                 | warehouses, locations, items, partners, CSV import, scan lookup                    |
| `inventory.ts`                                              | balances, ledger, moves, adjustments, reconcile, quantity limits                   |
| `inbound.ts`, `outbound.ts`, `tasks.ts`, `counts.ts`        | the workflow schemas and status enums                                              |
| `dashboard.ts`, `audit.ts`, `client-errors.ts`, `health.ts` | the remaining endpoints                                                            |

## 6. Backend (`apps/api`)

### Express 5 (`express` 5.3)

**What, simply:** a small framework that turns Node.js into a web server with **routes** ("when
someone sends `POST /api/v1/asns/123/receipts`, run this function") and **middleware**
(functions that every request passes through in order, like airport security checkpoints).

**Where:**

- `apps/api/src/app.ts`: builds the app and sets the middleware order (logger → security headers
  → CORS → JSON body → cookies → health → rate limit → auth routes → protected modules → 404 →
  error handler).
- `apps/api/src/modules/*/*.routes.ts`: each module's routes, e.g. `inbound.routes.ts`:

```ts
router.post(
  '/:id/receipts',
  receive, // requirePermission('inbound:receive')
  validate({ params: IdParamsSchema, body: ReceiveSchema }),
  onceOnly, // idempotency (exactly once)
  receiveGoods, // the handler → service.receive(...)
);
```

**Why Express 5:** the most widely known Node framework (easy to hire for, huge documentation),
small enough to understand fully, and version 5 forwards errors from `async` functions to the
error handler automatically (fewer forgotten `try/catch`).

**How our backend code is layered** (each module folder has the same files):

| Layer      | File                   | Job                                                               | May NOT                       |
| ---------- | ---------------------- | ----------------------------------------------------------------- | ----------------------------- |
| Routes     | `x.routes.ts`          | URL + guards + validation → call one service method → send JSON   | contain business rules or SQL |
| Service    | `x.service.ts`         | business rules, state changes, transactions, audit                | know about HTTP (`req`/`res`) |
| Repository | `x.repository.ts`      | database queries only; **always** filter by `org_id`              | contain rules                 |
| Posting    | `inventory.posting.ts` | **the only code that changes stock** (ledger + balances together) | be bypassed                   |

This separation means a rule (e.g. "can't receive into a closed ASN") lives in exactly one place,
and tests can call services without HTTP.

**The modules** (`apps/api/src/modules/`):

| Module          | Responsibility                                                              |
| --------------- | --------------------------------------------------------------------------- |
| `auth`          | login, refresh, logout, me; passwords (`password.ts`); tokens (`tokens.ts`) |
| `org`           | organization members                                                        |
| `masterdata`    | warehouses, locations, items, partners, CSV import, lookup                  |
| `inventory`     | balances, ledger, moves, adjustments, reconcile, `postMovement`             |
| `inbound`       | ASNs, check-in, receipts, void, complete                                    |
| `outbound`      | orders, allocation, release, shipments                                      |
| `tasks`         | putaway / pick / count task queue                                           |
| `counts`        | cycle counts, review, approve, recount                                      |
| `dashboard`     | KPIs in one read-only snapshot                                              |
| `audit`         | the audit log (written by all modules; read API)                            |
| `client-errors` | browser crash reports into the logs                                         |
| `health`        | `/health/live`, `/health/ready`, `/api/v1/health`                           |

**Important helpers** (`apps/api/src/lib/`):

| File                  | What it does                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `errors.ts`           | typed errors (`NotFoundError`, `ConflictError`, `BusinessRuleError`…) with stable codes          |
| `pg-errors.ts`        | turns PostgreSQL error codes into friendly errors (duplicate → 409, timeout → 503 + Retry-After) |
| `command-tx.ts`       | runs a command in one transaction and stores its response for idempotent replay                  |
| `idempotency.ts`      | claims/completes/releases idempotency keys in the `idempotency_keys` table                       |
| `keyset.ts`           | cursor-based paging (fast "next page" at any size)                                               |
| `sequences.ts`        | generated numbers per organization (ASN-1002, SO-5002, CC-0003)                                  |
| `concurrency-gate.ts` | lets only N password checks run at once                                                          |
| `request-context.ts`  | who is calling, which tenant, request id, logger: passed to every service call                   |
| `logger.ts`           | pino setup with redaction                                                                        |

### cookie-parser (`cookie-parser` 1.4)

**What:** reads the `Cookie` header into `req.cookies`. **Where:** `app.ts`; used only by the
auth controller to read the refresh-token cookie `wms_rt`. **Why:** the refresh token lives in an
httpOnly cookie that JavaScript in the page can't read (safer than localStorage).

### csv-parse (`csv-parse` 7.0.3, pinned exactly)

**What:** turns CSV text into rows. **Where:**
`apps/api/src/modules/masterdata/import/csv.ts` (CSV import) and the seed scripts. **Why:**
CSV has tricky rules (quotes, commas inside fields, line breaks); a proven parser avoids bugs.
Pinned to an exact version because it parses untrusted uploads.

### uuid (`uuid` 14)

**What:** generates universally unique ids like `0193f1c2-…`. **Where:** `apps/api/src/lib/ids.ts`
(`newId()`), used for every row id. **Why:** ids can be created in the application before the row
is inserted (useful in transactions), they don't reveal how many records exist, and they never
collide across tenants or servers. We use time-ordered UUIDs (v7) so new rows sort roughly by
time, which keeps database indexes efficient.

### Supertest (dev) — see §13.

## 7. Database: PostgreSQL, pg, Drizzle ORM, drizzle-kit

### PostgreSQL 16

**What, simply:** a database server: a very reliable program that stores data in **tables**
(rows and columns) and answers questions in **SQL**. It guarantees that a group of changes either
all happen or none do (**transactions**), and lets one request **lock** rows so two people can't
change the same stock at once.

**Where:** runs on this laptop on port **5435**, with two databases: `wms_dev` (yours) and
`wms_test` (disposable, for automated tests). In production: Neon (managed Postgres). The tables
are defined in `apps/api/src/db/schema/`:

| Schema file      | Tables                                                                      |
| ---------------- | --------------------------------------------------------------------------- |
| `identity.ts`    | `organizations`, `users`, `memberships`, `refresh_tokens`                   |
| `master-data.ts` | `warehouses`, `locations`, `items`, `item_barcodes`, `partners`             |
| `inventory.ts`   | `inventory_balances` (current stock), `inventory_transactions` (the ledger) |
| `inbound.ts`     | `asns`, `asn_lines`, `receipt_lines`                                        |
| `outbound.ts`    | `orders`, `order_lines`, `allocations`, `shipments`                         |
| `tasks.ts`       | `tasks`                                                                     |
| `counts.ts`      | `counts`, `count_lines`                                                     |
| `platform.ts`    | `audit_log`, `org_sequences`, `idempotency_keys`                            |

**Why PostgreSQL** ([ADR-0003](docs/adr/0003-postgres-and-drizzle.md)): inventory is exactly
the kind of data that needs strict correctness: transactions, row locks (`SELECT … FOR UPDATE`),
`CHECK` constraints (on hand can never go negative, even if our code had a bug), foreign keys,
and fast indexes. It's free, open source, and every cloud offers it.

**Key database ideas used here:**

- **Multi-tenancy by column** ([ADR-0006](docs/adr/0006-multi-tenancy-shared-schema.md)): every
  tenant table has `org_id`; every query filters by it. Phase 10b adds Row-Level Security.
- **Append-only ledger** ([ADR-0005](docs/adr/0005-append-only-inventory-ledger.md)):
  `inventory_transactions` rows are only inserted, never updated; `inventory_balances` is the
  running total, updated in the same transaction.
- **Lock order** ([ADR-0017](docs/adr/0017-stock-posting-lock-order-and-double-entry.md)):
  balance rows are always locked in the same (location, item) order, so two transactions can't
  deadlock each other.
- **Optimistic concurrency** ([ADR-0013](docs/adr/0013-optimistic-concurrency-version-column.md)):
  a `version` column catches two people editing the same record.

### pg (`pg` 8.23) — the PostgreSQL driver

**What:** the low-level library that opens network connections to PostgreSQL and sends SQL.
**Where:** `apps/api/src/db/pool.ts` creates a **connection pool** (default 10 connections,
`DB_POOL_MAX`) with a per-statement timeout (`DB_STATEMENT_TIMEOUT_MS`, 15 s). **Why a pool:**
opening a database connection is slow; a pool keeps a few open and lends them to requests.

### Drizzle ORM (`drizzle-orm` 0.45)

**What, simply:** an **ORM** (Object-Relational Mapper) lets you write database queries in
TypeScript instead of raw SQL strings, with full type checking. Drizzle is a "thin" ORM: what you
write looks like SQL, so you still understand exactly what runs.

**Example** (a repository query, simplified):

```ts
const rows = await exec
  .select({ id: items.id, sku: items.sku })
  .from(items)
  .where(and(eq(items.orgId, orgId), eq(items.isActive, true)))
  .orderBy(items.sku)
  .limit(25);
// rows is typed: { id: string; sku: string }[]
```

**Where:** `apps/api/src/db/client.ts` (creates `db`, defines `withTx`), the schema files, and
every `*.repository.ts`. For complex reports (dashboard) we use Drizzle's `sql` template to write
plain SQL safely (values are always sent as parameters, which prevents SQL injection).

**Why Drizzle:** type-safe without hiding SQL; small and fast; schema in TypeScript; works with
the plain `pg` pool, so timeouts and locks behave exactly as PostgreSQL documents.

### drizzle-kit (`drizzle-kit` 0.31, dev only)

**What:** generates **migration** files: SQL scripts that change the database structure step by
step (create table, add column). **Where:** `apps/api/drizzle/` (generated SQL),
`drizzle.config.ts`; commands `pnpm db:generate`, `pnpm db:check`. Our own `pnpm db:migrate`
applies them (`apps/api/src/cli/migrate.ts`). **Why:** every developer and every server gets the
exact same database structure, in order, and changes are reviewed like code.

## 8. Security libraries: argon2, jose, cookies, helmet, cors, rate limiting

### @node-rs/argon2 (`@node-rs/argon2` 2.2)

**What:** a password-hashing algorithm (argon2id, recommended by OWASP), implemented in Rust for
speed. A **hash** is a one-way scramble: you can check a password against it, but you can't get
the password back. It's deliberately slow (~30–50 ms) so guessing millions of passwords is
impractical. **Where:** `apps/api/src/modules/auth/password.ts`; wrapped by the concurrency gate
in `auth.service.ts`. **Why this package:** prebuilt binaries (no compiler needed on Windows),
fast, and it runs off the main thread so other requests aren't blocked.

### jose (`jose` 6.3)

**What:** creates and verifies **JWTs** (JSON Web Tokens): small signed text tokens that say "this
is user X of organization Y with role Z, valid until 10:15". The server can verify the signature
without a database lookup. **Where:** `apps/api/src/modules/auth/tokens.ts` (sign, verify;
HS256; 15-minute access tokens). **Why:** well-maintained, standards-compliant, no native code.
See [ADR-0004](docs/adr/0004-auth-jwt-refresh-rotation.md) and handbook chapter 05.

### helmet (`helmet` 9)

**What:** sets protective HTTP headers on API responses (`X-Content-Type-Options: nosniff`, no
framing, no caching hints that leak data, etc.). **Where:**
`apps/api/src/middleware/security.ts` → `securityHeaders()`. **Why:** one line closes a list of
well-known browser attack tricks. (The web app's own headers, including the CSP, are in
`apps/web/security-headers.ts`.)

### cors (`cors` 2.8)

**What:** CORS (Cross-Origin Resource Sharing) decides which **other websites** may call our API
from a browser. **Where:** `security.ts` → `corsPolicy(config)`, allowed origins from
`CORS_ORIGIN`. **Why:** in normal use the browser calls the API through the **same origin** (a
proxy, §10), so CORS stays strict; it only matters for development tools or future integrations.

### express-rate-limit (`express-rate-limit` 8.7)

**What:** counts requests per key (IP address, user, sign-in target) in a time window and answers
`429 Too Many Requests` when over the limit. **Where:** `security.ts`: per-IP API limit, per-user
limit after authentication, two sign-in limiters, and a client-error-report limiter. **Why:**
protects against floods, password guessing and runaway scripts. See
[ADR-0028](docs/adr/0028-per-user-rate-limits-and-web-csp.md).

## 9. Logging: pino

### pino (`pino` 10.4), pino-http (`pino-http` 11), pino-pretty (dev)

**What:** pino writes **structured logs**: each line is a JSON object
(`{"level":"info","requestId":"…","orgId":"…","msg":"goods received","qty":9}`) instead of loose
text, so log platforms can search and filter them. `pino-http` logs every request with a
**request id** and duration. `pino-pretty` makes them colourful and readable in your terminal
during development.

**Where:** `apps/api/src/lib/logger.ts` (setup, redaction of passwords/tokens/cookies/SQL
parameters), `apps/api/src/middleware/http-logger.ts` (request id, access log). Services log
business events through `ctx.log`.

**Why:** the request id ties together the browser's error panel ("reference id"), every log line
of that request, and the problem+json error. pino is among the fastest Node loggers, so logging
doesn't slow the API.

## 10. Frontend (`apps/web`)

### React 19 (`react`, `react-dom` 19.3)

**What, simply:** a library for building user interfaces out of **components**: small reusable
functions that return what should be on screen. When data changes, React updates only the parts
of the page that changed.

**Example** (simplified from `apps/web/src/components/ui/error-panel.tsx`):

```tsx
export function ErrorPanel({ error, what, onRetry }: Props) {
  const text = describeError(error, what); // { title, detail, retryable, requestId }
  return (
    <div role="alert">
      <h2>{text.title}</h2>
      <p>{text.detail}</p>
      {text.retryable && <Button onClick={onRetry}>Try again</Button>}
    </div>
  );
}
```

The HTML-like syntax is **JSX**. `{…}` inserts values. React escapes inserted text automatically,
which prevents most XSS attacks.

**Where:** every `.tsx` file under `apps/web/src`. Entry: `main.tsx` mounts `<App />` into
`index.html`'s `<div id="root">`. `app/app.tsx` wraps the app in providers (query client, auth,
router, toasts).

**Why React:** the most widely used UI library (huge community, easy to hire for), component
model fits a WMS with many similar screens, and React 19 brings better performance.

**Hooks** are functions starting with `use…` that give components abilities: `useState` (remember
a value), `useEffect` (do something after rendering), and our own like `useAsn(id)` or
`useAuth()`.

### Vite 8 (`vite`, `@vitejs/plugin-react`, dev)

**What:** the **dev server** and **bundler**. In development it serves files instantly and updates
the browser the moment you save (hot reload). For production (`pnpm build`) it bundles all
TypeScript, CSS and images into a few optimised files in `apps/web/dist/`.

**Where:** `apps/web/vite.config.ts`:

- the **proxy**: requests to `/api/*` from the browser on port 5173 are forwarded to the API on
  port 3000. The browser thinks it's one website (**same origin**), which allows the strict
  refresh cookie and avoids CORS ([ADR-0007](docs/adr/0007-hosting-and-same-origin-proxy.md));
- `vite preview` serves the production build with the production security headers (used by the
  E2E tests);
- hidden source maps for error tracking.

**Why Vite:** very fast, simple config, the standard for new React projects.

**Code splitting:** pages are loaded only when visited (`React.lazy` + dynamic `import()`); the
camera decoder and the dashboard chart load on demand. The main bundle is ~181 kB gzipped.

### React Router 8 (`react-router` 8.5)

**What:** maps the **URL** to a screen without reloading the page (`/inbound/123` → ASN detail),
supports nested layouts, links, redirects and error pages. **Where:**
`apps/web/src/app/router.tsx` (all routes, guards like `<RequirePermission>`), layouts
`root-layout.tsx` (desktop shell) and `features/ops/ops-layout.tsx` (phone shell),
`route-error.tsx` (error boundary). **Why:** the standard router for React; nested routes let
the desktop and operator shells reuse the same task screens.

### TanStack Query 5 (`@tanstack/react-query` 5.108)

**What, simply:** manages **server data** in the browser: fetching, caching, refreshing,
retrying and sharing it between screens. You say "I need ASN 123" (`useAsn(id)`) and it handles
loading state, errors, caching and background refresh.

**Where:** `apps/web/src/app/query-client.ts` (global settings: retry only transient errors,
obey `Retry-After`, report unexpected errors, update the connection banner), and one `api.ts` per
feature (`features/inbound/api.ts`, `features/tasks/api.ts`…) defining hooks such as
`useAsns`, `useAsn`, `useAsnCommand`.

**Key ideas:**

- **Query** = read (`useQuery`), identified by a **key** like `['asns', 'detail', id]`.
- **Mutation** = change (`useMutation`), e.g. receive goods. After success we update the cache
  and **invalidate** related keys (`['inventory']`, `['tasks']`) so other screens refetch.
- **Paused mutations** when offline: they resume when the network returns
  ([ADR-0025](docs/adr/0025-connection-tolerant-not-offline-first.md)).

**Why:** without it, every screen would need its own loading/error/refresh code. It removes a
whole class of bugs (stale data, double requests).

### Our API client (`apps/web/src/lib/api-client.ts`, no library)

The one door from the browser to the API: `apiFetch(path, { schema })` adds the access token,
sends JSON, turns failures into `ApiError` (with code, detail, field errors, request id,
Retry-After), validates successful answers with the shared Zod schema, and **silently refreshes**
an expired token once (with a cross-tab lock so two tabs don't refresh at the same time).

## 11. Styling and UI components

### Tailwind CSS 4 (`tailwindcss`, `@tailwindcss/vite`, dev)

**What, simply:** instead of writing CSS files, you add small ready-made **utility classes**
directly in the markup: `className="rounded-lg border p-4 text-slate-600"` = rounded corners,
border, padding, grey text. Unused classes are removed from the production CSS.

**Where:** every component's `className`; theme and base styles in `apps/web/src/index.css`.
We added a custom `ops:` variant for operator-view sizes (`ops:min-h-12`).

**Why:** fast to build consistent screens, no naming debates, tiny final CSS. Our convention:
text no lighter than `slate-500` on white (accessibility contrast).

### Radix UI (`radix-ui` 1.10)

**What:** **unstyled but fully accessible** building blocks: dialogs, dropdowns, selects, tooltips.
They handle keyboard navigation, focus trapping, screen-reader roles and closing on Escape, which
are hard to get right yourself. **Where:** `components/ui/dialog.tsx`, `select-field.tsx` and
others. **Why:** accessibility by default, and we style them with Tailwind.

### class-variance-authority, clsx, tailwind-merge

| Package                          | What it does                                                                                                      | Where                                   |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `class-variance-authority` (cva) | defines component **variants** (a `variant` such as primary or outline, a `size` such as sm or lg) as class lists | `components/ui/button.tsx`, `badge.tsx` |
| `clsx`                           | joins class names conditionally (`clsx('p-2', isError && 'border-red-500')`)                                      | `lib/utils.ts` → `cn()`                 |
| `tailwind-merge`                 | resolves conflicting Tailwind classes (`p-2` + `p-4` → `p-4`)                                                     | `lib/utils.ts` → `cn()`                 |

Together they make the `cn(...)` helper used everywhere. This "copy the component code into your
repo and own it" approach is the shadcn/ui pattern (`apps/web/components.json`).

## 12. Forms, notifications, icons, QR

| Package                   | What, simply                                                                                       | Where                                                        | Why                                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `react-hook-form` 7.94    | manages form state (values, touched, errors) with very few re-renders                              | master-data dialogs, ASN/order forms                         | fast, little code                                                                                                    |
| `@hookform/resolvers` 7.0 | plugs a **Zod schema** into React Hook Form                                                        | same                                                         | the same shared schema validates the form and the API                                                                |
| `sonner` 2.0              | small **toast** notifications ("Received 9 × SKU-100 GOOD → DOCK-01"), announced to screen readers | `app/app.tsx` (`<Toaster>`), `toast.success(...)` in screens | feedback without blocking                                                                                            |
| `lucide-react` 1.96       | a set of clean **SVG icons** as React components (`<PackageCheck />`)                              | everywhere                                                   | consistent icons, only used ones are bundled                                                                         |
| `qrcode` 1.5              | **draws** QR codes as images                                                                       | `features/master-data/labels-page.tsx`                       | printable bin/item labels                                                                                            |
| `jsqr` 1.4                | **reads** QR codes from camera frames                                                              | `features/scan/qr-decoder.ts`, loaded lazily                 | fallback when the browser has no built-in `BarcodeDetector` ([ADR-0024](docs/adr/0024-camera-scanning-on-device.md)) |

The hand-made dashboard chart uses **no chart library**: plain SVG in
`features/dashboard/movements-chart.tsx` ([ADR-0027](docs/adr/0027-hand-made-svg-chart.md)).

## 13. Testing tools

| Tool                                                      | What, simply                                                                                            | Where                                            | Count today                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------- |
| **Vitest** 5.1                                            | the test runner: finds `*.test.ts` files, runs them, reports pass/fail                                  | every package (`vitest.config.ts`)               | 214 API, 56 web, 28 shared |
| **Supertest** 7.3                                         | sends fake HTTP requests to the Express app **in memory** (no network port)                             | `apps/api/src/**/*.test.ts`                      | —                          |
| **Real PostgreSQL** (`wms_test`)                          | integration tests run against a real database, because locks and constraints can't be faked             | `*.int.test.ts`, helpers in `apps/api/src/test/` | —                          |
| **Playwright** 1.66                                       | a robot that drives a real browser (Edge locally, Chromium in CI): clicks, types, checks what's visible | `apps/web/e2e/*.spec.ts`, `playwright.config.ts` | 15 tests                   |
| **@axe-core/playwright** 4.14                             | runs the axe accessibility rules on each page (contrast, labels, roles)                                 | `apps/web/e2e/support.ts`                        | every main page per role   |
| **Postman CLI** (installed on the machine, not a package) | runs a Postman collection of real HTTP requests with assertions                                         | `postman/wms-api.postman_collection.json`        | 19 requests, 89 checks     |
| **Load test** (our script)                                | many simulated users at once; measures speed and correctness                                            | `scripts/load-test.mjs`                          | 4 scenarios                |

**The testing pyramid:** many fast unit tests at the bottom, integration tests against a real
database in the middle, a few slow end-to-end browser tests at the top. Details:
[docs/handbook/08-testing.md](docs/handbook/08-testing.md).

## 14. Code quality tools: ESLint, Prettier, TypeScript compiler

| Tool                                  | What, simply                                                                                                      | Where                                              | Why                                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------ |
| **ESLint** 10 + `typescript-eslint` 8 | reads code and flags likely bugs and bad patterns (unused variables, floating promises, `console.log` in the API) | `eslint.config.js`, `pnpm lint`                    | catches mistakes the compiler allows |
| `@eslint/js`, `globals`               | ESLint's recommended base rules; definitions of browser/Node global variables                                     | `eslint.config.js`                                 | —                                    |
| `eslint-plugin-react-hooks` 7         | enforces the rules of React hooks (e.g. no hooks inside `if`)                                                     | web files                                          | prevents subtle React bugs           |
| `eslint-plugin-react-refresh`         | warns when a file breaks Vite's hot reload                                                                        | web files                                          | smooth development                   |
| `eslint-config-prettier`              | turns off ESLint rules that fight with Prettier                                                                   | `eslint.config.js`                                 | no duplicate formatting rules        |
| **Prettier** 3.10                     | **formats** code automatically (spacing, quotes, line width 100)                                                  | `.prettierrc.json`, `pnpm format` / `format:check` | no style debates; clean diffs        |
| **TypeScript compiler** (`tsc`)       | type checks (`pnpm typecheck`) and builds the API to JavaScript (`apps/api/dist`)                                 | `tsconfig*.json`                                   | see §3                               |
| **EditorConfig**                      | basic editor settings (UTF-8, LF line endings, indentation)                                                       | `.editorconfig`                                    | consistent files across editors      |

`pnpm check` runs format check + lint + typecheck + tests; CI runs the same on every push.

## 15. Containers and CI: Docker/Podman, nginx, GitHub Actions

### Docker / Podman

**What, simply:** a **container** packages an application with everything it needs (Node,
libraries, files) into an **image** that runs the same on any machine. Docker and Podman are two
tools that build and run them (Podman will be used on the personal laptop).

**Where:** `apps/api/Dockerfile`, `apps/web/Dockerfile`, `docker-compose.yml` (API + web +
Postgres together), `.dockerignore`. See [docs/handbook/09-containers.md](docs/handbook/09-containers.md).

**Why:** "works on my machine" becomes "works everywhere"; Render (our API host) runs the image.

### nginx

**What:** a fast web server. **Where:** the web Docker image serves the built React files with
nginx (`apps/web/nginx.conf.template`, `nginx-security-headers.conf`), including the security
headers and the `/api` proxy. In production on Netlify, Netlify plays this role.

### GitHub Actions (`.github/workflows/ci.yml`)

**What:** GitHub runs our checks automatically on every push and pull request. Jobs:

| Job        | What it does                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `quality`  | install, format check, lint, typecheck, all tests (with a real Postgres service), build                                              |
| `security` | secret scan (files + git history), licence allow-list, `pnpm audit`                                                                  |
| `e2e`      | fresh Postgres → random secrets → reset + seed → build → start API → Playwright (Chromium) → Postman CLI; uploads reports on failure |
| `docker`   | builds both container images                                                                                                         |

**Why:** nothing broken or insecure gets merged, even when you're in a hurry. (It runs for real
once the code is pushed to GitHub in Phase 11.)

## 16. Our own scripts

| Script                            | Command                  | What it does                                                                                                    |
| --------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/cli/migrate.ts`     | `pnpm db:migrate`        | apply new migrations                                                                                            |
| `apps/api/src/cli/seed.ts`        | `pnpm db:seed`           | add demo data that's missing                                                                                    |
| `apps/api/src/cli/reset.ts`       | `pnpm db:reset`          | wipe and rebuild a **disposable** database with the demo (refuses production and non-`_dev/_test/_local` names) |
| `apps/api/src/cli/seed-volume.ts` | `pnpm db:seed:volume`    | 200,000 movements in a separate tenant to measure query speed                                                   |
| `scripts/check-secrets.mjs`       | `pnpm security:secrets`  | finds keys/tokens/passwords in files and git history                                                            |
| `scripts/check-licenses.mjs`      | `pnpm security:licenses` | every production dependency's licence must be on the allow-list                                                 |
| (pnpm built-in)                   | `pnpm security:audit`    | known vulnerabilities in production dependencies                                                                |
| `scripts/load-test.mjs`           | `pnpm load-test`         | read / write / race / login-burst load test (disposable DB only)                                                |

## 17. Browser features we rely on (no library)

| Feature                            | Used for                                  | Where                            |
| ---------------------------------- | ----------------------------------------- | -------------------------------- |
| `fetch`                            | all HTTP calls                            | `lib/api-client.ts`              |
| Web Locks API                      | one token refresh at a time across tabs   | `api-client.ts`                  |
| `crypto.randomUUID()`              | idempotency keys                          | `features/*/api.ts`              |
| `sessionStorage`                   | task drafts survive reloads               | `features/tasks/task-draft.ts`   |
| `BarcodeDetector` + `getUserMedia` | camera QR scanning                        | `features/scan/`                 |
| Screen Wake Lock                   | keep the phone screen on during a task    | `features/ops/use-wake-lock.ts`  |
| Web Audio + Vibration              | scan beeps and buzz                       | `features/scan/scan-feedback.ts` |
| Web App Manifest                   | "Add to Home Screen" opens `/ops`         | `apps/web/public/`               |
| `MutationObserver`                 | set page title and focus after navigation | `app/route-a11y.tsx`             |

## 18. Things we deliberately did NOT use

| Not used                       | Why not (for now)                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Redux / Zustand (global state) | Server data lives in TanStack Query; the little client state left is React state or a tiny store (`lib/session-store.ts`)              |
| Next.js                        | We don't need server-side rendering for a signed-in tool; Vite + a separate API is simpler to host and to reason about                 |
| A chart library                | One chart didn't justify 50–250 kB; hand-made SVG ([ADR-0027](docs/adr/0027-hand-made-svg-chart.md))                                   |
| Microservices                  | One "modular monolith" is far simpler at this size and splits cleanly later ([ADR-0002](docs/adr/0002-modular-monolith.md))            |
| Redis, message queues          | Not needed for 1–2 clients; planned at scale (§20)                                                                                     |
| Sentry (error tracking)        | Our own `/client-errors` endpoint for now; Sentry in Phase 11 ([ADR-0029](docs/adr/0029-transient-errors-and-client-error-reports.md)) |
| localStorage for tokens        | Readable by any script on the page; we keep the access token in memory and the refresh token in an httpOnly cookie                     |

## 19. Every package at a glance

**Root (`package.json`, dev tools for all packages)**

| Package                                                                              | Purpose                                  |
| ------------------------------------------------------------------------------------ | ---------------------------------------- |
| `typescript`                                                                         | the TypeScript compiler                  |
| `eslint`, `@eslint/js`, `typescript-eslint`, `globals`                               | linting                                  |
| `eslint-plugin-react-hooks`, `eslint-plugin-react-refresh`, `eslint-config-prettier` | React lint rules, Prettier compatibility |
| `prettier`                                                                           | formatting                               |

**API (`apps/api/package.json`)**

| Package                    | Purpose                           | Main file(s)                                     |
| -------------------------- | --------------------------------- | ------------------------------------------------ |
| `express`                  | web framework                     | `app.ts`, `*.routes.ts`                          |
| `@wms/shared`              | shared contracts                  | everywhere                                       |
| `zod`                      | validation                        | `middleware/validate.ts`, `config/env.ts`        |
| `pg`                       | PostgreSQL driver + pool          | `db/pool.ts`                                     |
| `drizzle-orm`              | type-safe queries                 | `db/client.ts`, `db/schema/*`, `*.repository.ts` |
| `@node-rs/argon2`          | password hashing                  | `modules/auth/password.ts`                       |
| `jose`                     | JWT sign/verify                   | `modules/auth/tokens.ts`                         |
| `cookie-parser`            | read the refresh cookie           | `app.ts`, `auth.controller.ts`                   |
| `cors`                     | cross-origin policy               | `middleware/security.ts`                         |
| `helmet`                   | security headers                  | `middleware/security.ts`                         |
| `express-rate-limit`       | rate limits                       | `middleware/security.ts`                         |
| `pino`, `pino-http`        | structured logging, request ids   | `lib/logger.ts`, `middleware/http-logger.ts`     |
| `csv-parse`                | CSV import and seeds              | `modules/masterdata/import/csv.ts`               |
| `uuid`                     | ids                               | `lib/ids.ts`                                     |
| dev: `drizzle-kit`         | migrations                        | `drizzle.config.ts`                              |
| dev: `tsx`                 | run TS directly                   | scripts                                          |
| dev: `vitest`, `supertest` | tests                             | `*.test.ts`                                      |
| dev: `pino-pretty`         | readable dev logs                 | `pnpm dev`                                       |
| dev: `@types/*`            | type definitions for JS libraries | —                                                |

**Web (`apps/web/package.json`)**

| Package                                              | Purpose               | Main file(s)                               |
| ---------------------------------------------------- | --------------------- | ------------------------------------------ |
| `react`, `react-dom`                                 | UI library            | all `.tsx`                                 |
| `react-router`                                       | URL → screen          | `app/router.tsx`                           |
| `@tanstack/react-query`                              | server state          | `app/query-client.ts`, `features/*/api.ts` |
| `@wms/shared`, `zod`                                 | contracts, validation | `lib/api-client.ts`, forms                 |
| `react-hook-form`, `@hookform/resolvers`             | forms                 | dialogs                                    |
| `radix-ui`                                           | accessible primitives | `components/ui/*`                          |
| `class-variance-authority`, `clsx`, `tailwind-merge` | class helpers         | `components/ui/*`, `lib/utils.ts`          |
| `lucide-react`                                       | icons                 | everywhere                                 |
| `sonner`                                             | toasts                | `app/app.tsx`                              |
| `qrcode`                                             | draw QR labels        | `labels-page.tsx`                          |
| `jsqr`                                               | read QR (fallback)    | `features/scan/qr-decoder.ts`              |
| dev: `vite`, `@vitejs/plugin-react`                  | dev server + bundler  | `vite.config.ts`                           |
| dev: `tailwindcss`, `@tailwindcss/vite`              | styling               | `index.css`                                |
| dev: `vitest`                                        | unit tests            | `*.test.ts(x)`                             |
| dev: `@playwright/test`, `@axe-core/playwright`      | E2E + accessibility   | `e2e/`, `playwright.config.ts`             |
| dev: `@types/*`                                      | type definitions      | —                                          |

**Shared (`packages/shared/package.json`)**: `zod` (and `vitest` for its tests). Nothing else, on
purpose: the contract package must stay tiny and safe to load in both the browser and Node.

## 20. How it all scales from 1–2 clients to 1,000

| Part             | 1–2 clients (now)             | 1,000 clients (later)                                                                                                        | Why the current choice makes this easy                                                      |
| ---------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Web app          | static files on Netlify       | same, on a CDN                                                                                                               | static files scale almost infinitely                                                        |
| API              | 1 small Render instance       | many identical instances behind a load balancer                                                                              | the API is **stateless** (tokens are self-contained), so any instance can serve any request |
| Rate limits      | in memory per instance        | Redis or an API gateway, per-tenant quotas                                                                                   | the limiter is isolated in `security.ts`                                                    |
| Database         | one Postgres (Neon free tier) | bigger instance, connection pooler (PgBouncer), read replicas, ledger partitioned by time, big clients on their own database | every query already filters by `org_id`; the pool is in one file                            |
| Tenant isolation | `org_id` filters + tests      | + Row-Level Security (Phase 10b)                                                                                             | RLS policies key on the same `org_id`                                                       |
| Dashboard        | live queries                  | totals table, cache, nightly rollups                                                                                         | response shape stays the same                                                               |
| Errors           | logs + `/client-errors`       | Sentry, log platform with alerts, tracing (OpenTelemetry)                                                                    | request ids are already everywhere                                                          |
| Auth             | email + password              | SSO (Entra ID / Okta), MFA, key rotation                                                                                     | the token layer stays the same                                                              |
| Background work  | inside requests               | worker processes (CSV, reports, emails)                                                                                      | services are HTTP-free, so workers can reuse them                                           |

More: [docs/handbook/11-scaling.md](docs/handbook/11-scaling.md).

## 21. Glossary of beginner terms

| Term                     | Meaning                                                                                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **API**                  | Application Programming Interface: the set of URLs the frontend (or another system) calls to read or change data                                                                                                       |
| **REST**                 | A style of API using URLs for things (`/asns/123`) and HTTP methods for actions (GET read, POST create/act, PATCH edit)                                                                                                |
| **HTTP status**          | A number in every response: 200 OK, 201 created, 204 no content, 400 bad input, 401 not signed in, 403 not allowed, 404 not found, 409 conflict, 422 business rule, 429 too many, 500 bug, 503 temporarily unavailable |
| **JSON**                 | The text format used to send data (`{"qty": 9}`)                                                                                                                                                                       |
| **Middleware**           | A function every request passes through before the handler (logging, auth, validation)                                                                                                                                 |
| **Endpoint / route**     | One URL + method the API answers, e.g. `POST /api/v1/asns/:id/receipts`                                                                                                                                                |
| **Schema**               | A description of data's shape (Zod) or of the database tables (Drizzle)                                                                                                                                                |
| **Migration**            | A versioned script that changes the database structure                                                                                                                                                                 |
| **Transaction**          | A group of database changes that all happen or none do                                                                                                                                                                 |
| **Row lock**             | A database guarantee that only one transaction changes a row at a time                                                                                                                                                 |
| **ORM**                  | Library that maps database tables to code objects/types                                                                                                                                                                |
| **JWT**                  | A signed token proving who you are, checked without a database lookup                                                                                                                                                  |
| **Cookie (httpOnly)**    | Small data the browser stores and sends automatically; httpOnly ones can't be read by page scripts                                                                                                                     |
| **Hash**                 | One-way scramble used to store passwords safely                                                                                                                                                                        |
| **Idempotency key**      | A unique id per user action so a retried request is applied only once                                                                                                                                                  |
| **Tenant**               | One client organization; its data is isolated from others                                                                                                                                                              |
| **Component**            | A reusable piece of UI in React                                                                                                                                                                                        |
| **Hook**                 | A React function (`useSomething`) that gives a component state or behaviour                                                                                                                                            |
| **Bundle**               | The optimised JavaScript/CSS files the browser downloads                                                                                                                                                               |
| **Proxy**                | A server that forwards requests (Vite in dev, Netlify in production send `/api` to the API)                                                                                                                            |
| **Environment variable** | A setting given to a program from outside (`DATABASE_URL`), kept out of the code                                                                                                                                       |
| **CI**                   | Continuous Integration: automatic checks on every code change                                                                                                                                                          |
| **Container**            | A packaged, portable app with everything it needs                                                                                                                                                                      |
| **Monorepo**             | One repository holding several related packages                                                                                                                                                                        |
| **Lint**                 | Automatic code review for likely mistakes                                                                                                                                                                              |
| **E2E test**             | A test that drives the real app in a real browser                                                                                                                                                                      |
