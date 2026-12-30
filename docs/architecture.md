# WMS — Architecture

> Living document. It describes the system **as designed** (plan v3) and is updated in the same
> change as the code whenever a design decision changes. The reasons behind each decision live
> in [`adr/`](adr/README.md). The learning-oriented explanation lives in [`handbook/`](handbook/README.md).

---

## 1. What we are building

A multi-tenant **Warehouse Management System** that tracks every unit of stock from the truck
arriving at the dock to the parcel leaving on a carrier, with a full audit trail.

**Goals**

1. A clean, enterprise-grade application for a live feedback demo with 1–2 clients.
2. A codebase that teaches the stack: every layer is explained in the handbook and build log.

**v1 scope**

| Area          | Included                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| Master data   | Warehouse, location hierarchy (Zone → Aisle → Rack → Level → Bin), SKUs, barcodes, partners, CSV import |
| Inbound       | ASN, check-in (carrier, trailer, dock door), receiving (good/damaged), discrepancy, putaway             |
| Inventory     | Append-only ledger, balances per item × location, moves, adjustments                                    |
| Outbound      | Sales orders, allocation, pick tasks, staging, shipment with tracking no. + packing slip                |
| Cycle counts  | Blind count, variance, manager approval, adjustment                                                     |
| Operator view | Mobile-first `/ops` with "Scan or enter" input; printable QR labels                                     |
| Platform      | Auth, RBAC, tenant isolation, audit log, idempotency, OpenAPI, structured logging                       |

**Out of scope for v1:** LPNs, lots/expiry (column reserved), UoM conversion, carrier
integrations, EDI, wave picking, slotting, labour management, offline mode, billing,
return-to-vendor. Hardware scanners are not required but work automatically (keyboard wedge).

---

## 2. System context

```mermaid
flowchart LR
  subgraph Browser
    SPA["React SPA<br/>(desktop + /ops mobile view)"]
  end
  subgraph Host["Netlify (prod) / Vite dev server (local)"]
    STATIC["Static files"]
    PROXY["/api/* proxy"]
  end
  subgraph API["Render (prod) / localhost:3000"]
    EXP["Express 5 API<br/>modular monolith"]
  end
  DB[("PostgreSQL 16<br/>Neon (prod) / local service")]

  SPA -->|HTML/JS/CSS| STATIC
  SPA -->|"fetch /api/v1/... (same origin, cookies)"| PROXY
  PROXY --> EXP
  EXP -->|"SQL over TLS (pooled)"| DB
```

**Why a proxy?** The browser only ever talks to one origin. The refresh-token cookie is then a
first-party `SameSite=Strict` cookie and we avoid cross-site cookie and CORS problems.
Locally the Vite dev server does the proxying; in production Netlify does
([ADR-0007](adr/0007-hosting-and-same-origin-proxy.md)).

---

## 3. Repository layout (pnpm monorepo)

```
wms-demo/
├─ apps/
│  ├─ api/        @wms/api    Express 5 + TypeScript + Drizzle (Dockerfile)
│  └─ web/        @wms/web    React 19 + Vite + TanStack (Dockerfile)
├─ packages/
│  └─ shared/     @wms/shared Zod schemas, enums, error codes, permissions
├─ postman/       API collections + environments (contract tests via Postman CLI)
├─ docs/          architecture, ADRs, handbook, build log, glossary, conventions, demo script
├─ .github/workflows/ci.yml
├─ docker-compose.yml
└─ root config    package.json, pnpm-workspace.yaml, tsconfig.base.json, eslint, prettier …
```

One repo, three packages, deployed separately (web → Netlify, api → Render). See
[ADR-0001](adr/0001-pnpm-monorepo.md).

---

## 4. Backend architecture

### 4.1 Modular monolith

One deployable process, internally split into **domain modules** that do not reach into each
other's tables. A module calls another module only through its **service** interface.

```
modules/
  auth/        login, refresh, logout, me
  org/         organizations, users, memberships
  masterdata/  warehouses, locations, items, barcodes, CSV import, lookup
  inventory/   ledger, balances, the single write path inventory.post()
  inbound/     ASNs, check-in, receipts, putaway
  outbound/    orders, allocation, picking, shipments
  tasks/       task queue (PUTAWAY / PICK / COUNT)
  counts/      cycle count sessions
  dashboard/   read-only KPIs across modules (one snapshot, plain SQL)
  audit/       business audit log (written by every module; read API GET /audit, Phase 10)
  client-errors/  browser crash reports → API logs (Phase 10, ADR-0029)
  health/      /health/live, /health/ready
```

See [ADR-0002](adr/0002-modular-monolith.md).

### 4.2 Request pipeline

```mermaid
flowchart LR
  R[HTTP request] --> A[requestId] --> B[pino-http logger] --> C[helmet / cors]
  C --> D[rate limit] --> E[authenticate JWT] --> F[tenant scope org_id]
  F --> G[requirePermission] --> H[validate Zod] --> I[controller]
  I --> J[service] --> K[repository] --> DB[(Postgres)]
  I -. throws AppError .-> X[error handler → problem+json]
```

| Layer      | Responsibility                                                   | Must NOT                    |
| ---------- | ---------------------------------------------------------------- | --------------------------- |
| Middleware | Cross-cutting: IDs, logging, security, auth, tenancy, validation | Contain business rules      |
| Controller | Map HTTP ↔ service call; choose status code                      | Touch the DB, contain rules |
| Service    | Business rules, state machines, transactions (`withTx`)          | Know about `req`/`res`      |
| Repository | SQL only; **every** query filtered by `org_id`                   | Make decisions              |

### 4.3 Inventory integrity

- **Single write path:** only `postMovement(tx, ctx, movement)` in
  `modules/inventory/inventory.posting.ts` inserts into `inventory_transactions` and updates
  `inventory_balances`. Every feature (receive, putaway, pick, ship, adjust) goes through it.
  ([ADR-0005](adr/0005-append-only-inventory-ledger.md),
  [ADR-0017](adr/0017-stock-posting-lock-order-and-double-entry.md))
- **Double entry:** a move is two ledger rows (−n at the source, +n at the target) sharing one
  `movement_id`, so the sum of every movement is visible and checkable.
- **Endpoints (Phase 4):** `GET /inventory/balances`, `GET /inventory/transactions`,
  `POST /inventory/adjustments`, `POST /inventory/moves`, `GET /inventory/reconcile` (admin).
- **Append-only ledger:** a trigger and DB grants reject `UPDATE`/`DELETE` on the ledger.
  Mistakes are fixed with a compensating `ADJUSTMENT`, never by editing history.
- **Constraints as the last line of defence:** `CHECK (on_hand >= 0)`,
  `CHECK (allocated >= 0 AND allocated <= on_hand)`.
- **Concurrency:** `READ COMMITTED` + `SELECT … FOR UPDATE` on balance rows, always locked in a
  fixed order (location_id, item_id) to avoid deadlocks; `FOR UPDATE SKIP LOCKED` for task
  claiming.
- **Idempotency:** stock commands require an `Idempotency-Key` header; a repeated key returns
  the stored response (`Idempotent-Replayed: true`) instead of posting stock twice (double-tap,
  retry on flaky Wi-Fi). Same key with a different body → 422; still running → 409 with
  `Retry-After`. Keys live 24 h. ([ADR-0016](adr/0016-idempotency-keys-for-stock-changes.md))

### 4.4 Errors

All errors leave the API as **RFC 9457 `application/problem+json`**:

```json
{
  "type": "https://wms.local/problems/inventory-insufficient",
  "title": "Insufficient inventory",
  "status": 409,
  "code": "INVENTORY_INSUFFICIENT",
  "detail": "Location A-01-02 has 1 available of SKU-100; 2 requested.",
  "instance": "/api/v1/orders/…/allocate",
  "requestId": "01J…"
}
```

- Typed hierarchy: `AppError` → `ValidationError` (400), `UnauthorizedError` (401),
  `ForbiddenError` (403), `NotFoundError` (404), `ConflictError` (409),
  `BusinessRuleError` (422).
- Postgres errors are translated: unique violation `23505` → 409, check violation `23514` →
  409/422 with a domain code, FK violation `23503` → 409.
- Unknown errors → 500 with a generic message; the stack trace goes to logs only.
- See [ADR-0009](adr/0009-error-handling-problem-json.md).

### 4.5 Logging & observability

- **pino** JSON logs, one line per event, to stdout (the platform collects them).
- Every line carries `requestId`, and after auth `orgId` and `userId`.
- Levels: `debug` locally, `info` in production. `trace` for deep debugging only.
- Redaction: `password`, `authorization`, `cookie`, `*.token`, `refreshToken` are replaced
  with `[Redacted]` before writing.
- **Technical logs ≠ audit log.** Logs are for engineers and expire; `audit_log` is a business
  record in the database ("user X approved count variance −1 at A-01-02").
- Health: `/health/live` (process is up, never checks dependencies), `/health/ready` (DB
  reachable; 503 when not — used by Render/containers to decide whether to send traffic) and
  `/api/v1/health` (same data for the web status page, always 200). In production the DB
  failure reason is reduced to `unavailable`; details go to the logs only.

### 4.6 Configuration

Environment variables are parsed by a Zod schema at startup. Missing or invalid → the process
exits immediately with a clear message (**fail fast**) rather than failing on the first request.
Templates: [`apps/api/.env.example`](../apps/api/.env.example), [`.env.example`](../.env.example).

---

## 5. Data model (summary)

All tables have `id uuid` (UUIDv7, generated by the app), `org_id` (except `organizations`),
`created_at`/`updated_at timestamptz` (UTC).

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  users ||--o{ memberships : has
  users ||--o{ refresh_tokens : owns
  organizations ||--o{ warehouses : owns
  warehouses ||--o{ locations : contains
  locations ||--o{ locations : parent_of
  items ||--o{ item_barcodes : has
  asns ||--o{ asn_lines : has
  asns ||--o{ receipt_lines : received_as
  asn_lines ||--o{ receipt_lines : counts
  asns ||--o{ tasks : putaway
  orders ||--o{ tasks : pick
  allocations ||--o| tasks : picked_by
  items ||--o{ inventory_balances : stocked_as
  locations ||--o{ inventory_balances : holds
  inventory_transactions }o--|| items : moves
  orders ||--o{ order_lines : has
  order_lines ||--o{ allocations : reserved_by
  orders ||--o| shipments : shipped_as
  counts ||--o{ tasks : count
  counts ||--o{ count_lines : has
  tasks ||--o{ count_lines : records
  count_lines }o--|| inventory_transactions : adjusted_by
  organizations ||--o{ org_sequences : numbers
  tasks }o--o| items : about
```

| Group       | Tables                                                                                                                                                                                                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity    | `organizations`, `users`, `memberships(role)`, `refresh_tokens`                                                                                                                                                                                                                                                                   |
| Master data | `warehouses`, `locations(warehouse_id, parent_id, kind, type, code, path)`, `items(sku, uom, home_location_id)`, `item_barcodes`, `partners(type)` — all with `version`, `is_active`, tenant-safe composite FKs (Phase 3, [03 §12](handbook/03-database.md#12-phase-3-patterns-composite-keys-pattern-indexes-keyset-savepoints)) |
| Inbound     | `asns(status, carrier, trailer_no, dock_location_id, arrived_at)`, `asn_lines(expected_qty)`, `receipt_lines(qty, condition GOOD/DAMAGED, movement_id, voided_at)` — no separate receipts table: one truck per ASN (Phase 5, [ADR-0018](adr/0018-inbound-asn-receipts-model.md))                                                  |
| Inventory   | `inventory_transactions(movement_id, type, qty_delta, balance_after, reason)` (append-only), `inventory_balances(on_hand, allocated, version)`                                                                                                                                                                                    |
| Work        | `tasks(type PUTAWAY/PICK/COUNT, status, asn_id or order_id + allocation_id or count_id, item/qty (null for COUNT), from/suggested/to location, assigned_to, override_reason)`, CHECK per type (Phase 5–7, [ADR-0019](adr/0019-generic-tasks-and-putaway.md), [ADR-0021](adr/0021-order-lifecycle-pick-tasks-and-shipping.md))     |
| Outbound    | `orders(number, customer_id, warehouse_id, status, ship_by, milestone timestamps, version)`, `order_lines(qty)`, `allocations(location, qty, status ACTIVE/PICKED/SHIPPED/RELEASED)`, `shipments(carrier, tracking_no, movement_id)` one per order (Phase 6, [ADR-0020](adr/0020-reservations-and-allocation-strategy.md))        |
| Counts      | `counts(number CC-0001, warehouse_id, status, review_at, closed_at, approved_by, version)`, `count_lines(task_id, location, item, expected_qty snapshot, counted_qty, status COUNTED/APPROVED/SUPERSEDED, movement_id)` (Phase 7, [ADR-0022](adr/0022-blind-cycle-counts-snapshot-and-stale-check.md))                            |
| Platform    | `audit_log`, `idempotency_keys`, `org_sequences(org_id, name, value)` for generated numbers ([ADR-0023](adr/0023-org-sequences-generated-numbers.md))                                                                                                                                                                             |

Location types: `RECEIVING`, `STORAGE`, `STAGING`, `SHIPPING`, `QUARANTINE`.
Ledger movement types: `RECEIPT`, `MOVE`, `PICK`, `SHIP`, `ADJUSTMENT`.
`lot_id` is nullable and reserved for a later lots/expiry feature.

### 5.1 State machines

```mermaid
stateDiagram-v2
  direction LR
  [*] --> OPEN
  OPEN --> ARRIVED: check in (carrier, trailer, dock)
  OPEN --> CANCELLED: cancel
  ARRIVED --> RECEIVING: first receipt line
  RECEIVING --> RECEIVED: complete (putaway tasks created)
  RECEIVING --> CLOSED: complete (nothing good to put away)
  RECEIVED --> CLOSED: last putaway task done
  CLOSED --> [*]
  CANCELLED --> [*]
```

_(ASN lifecycle shown; the others follow the same pattern.)_

| Entity | States                                                                                                                                                      |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ASN    | OPEN → ARRIVED → RECEIVING → RECEIVED → CLOSED (or CANCELLED)                                                                                               |
| Task   | OPEN ⇄ IN_PROGRESS (claim / release) → DONE (or CANCELLED, e.g. when its count is cancelled)                                                                |
| Order  | OPEN → ALLOCATED / PARTIALLY_ALLOCATED → PICKING → PICKED → SHIPPED (or CANCELLED before picking) — [07 §5.2](handbook/07-wms-domain.md#52-the-orders-life) |
| Count  | COUNTING → REVIEW → CLOSED; REVIEW → COUNTING (recount); CANCELLED from COUNTING or REVIEW — [07 §6.6](handbook/07-wms-domain.md#66-the-counts-life)        |

Transitions are enforced in the service layer; an illegal transition throws
`BusinessRuleError` (422) with a code such as `ASN_INVALID_STATE` or `ORDER_INVALID_STATE`.

---

## 6. Security

| Concern          | Approach                                                                                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Passwords        | argon2id hashes; never logged                                                                                                                                                                                                                      |
| Session          | 15-min JWT access token **in memory**; 7-day rotating refresh token in `httpOnly`, `Secure`, `SameSite=Strict` cookie, stored **hashed**; reuse of an old token revokes the whole token family ([ADR-0004](adr/0004-auth-jwt-refresh-rotation.md)) |
| Authorization    | Permission-based RBAC (`inventory:adjust`, `counts:approve` …) mapped from roles Admin / Manager / Operator / Viewer in `@wms/shared` ([ADR-0012](adr/0012-rbac-roles-as-permission-bundles.md))                                                   |
| Tenant isolation | `org_id` from the token, applied in every repository query; Postgres Row-Level Security planned for scale ([ADR-0006](adr/0006-multi-tenancy-shared-schema.md))                                                                                    |
| Input            | Zod validation at every boundary (forms, API, env, CSV)                                                                                                                                                                                            |
| HTTP             | helmet headers, strict CORS, rate limiting (stricter on `/auth`)                                                                                                                                                                                   |
| Secrets          | `.env` git-ignored; only `.env.example` committed; platform secret stores in prod                                                                                                                                                                  |
| Least privilege  | App DB role `wms_app` owns only the `wms_*` databases; ledger has no UPDATE/DELETE grant                                                                                                                                                           |

---

## 7. Frontend architecture

- **React 19 + Vite** SPA; **React Router v8** (data routers, lazy routes; v8 was current at build time — same APIs as v7).
- **TanStack Query** for all server state (caching, retries, invalidation). No global store for
  server data.
- **React Hook Form + Zod** — the _same_ schema from `@wms/shared` validates the form and the API.
- **shadcn/ui + Tailwind v4** — accessible primitives we own (copied into `components/ui`).
- **TanStack Table** for large, sortable, filterable lists.
- Feature folders: `features/inbound`, `features/inventory`, … each with pages, components,
  hooks and API calls.
- `<CodeInput>` ("Scan or enter"): typed code + Enter, or typeahead; resolves via
  `GET /api/v1/lookup?code=` and shows an inline confirmation. A hardware scanner in keyboard
  mode "types" the code + Enter, so it works with no extra code ([ADR-0008](adr/0008-manual-code-entry-instead-of-scanner.md)).
- Error boundary per route; API problem+json errors mapped to form fields (400) or toasts.
- **Two shells, one set of screens (Phase 8)**: the desktop app (`RootLayout`) and the operator
  view `/ops` (`OpsLayout`: phone-first, no desktop nav). The same put-away / pick / count screens
  run in both; the shell provides routes, scan settings (beeps, hidden soft keyboard) and the
  `ops:` CSS variant through React context. Camera QR scanning decodes on the device
  (BarcodeDetector, else lazy jsQR — [ADR-0024](adr/0024-camera-scanning-on-device.md)); task
  drafts and paused mutations ride out Wi-Fi drops without an offline mode
  ([ADR-0025](adr/0025-connection-tolerant-not-offline-first.md)).
- **Dashboard (Phase 9)**: managers, admins and viewers land on `/`; one query
  (`GET /api/v1/dashboard`, polled every 30 s) feeds every tile. The API's `dashboard` module
  computes all sections in one read-only snapshot, each section only if the caller may read its
  source ([ADR-0026](adr/0026-dashboard-live-aggregates-one-snapshot.md)); the chart is
  hand-made SVG with a table view ([ADR-0027](adr/0027-hand-made-svg-chart.md)).

---

## 8. Environments & deployment

| Environment           | Web                   | API                         | Database                      |
| --------------------- | --------------------- | --------------------------- | ----------------------------- |
| This laptop (dev)     | Vite dev server :5173 | `tsx watch` :3000           | Local PostgreSQL 16.4 service |
| Personal laptop       | Podman compose        | Podman compose              | `postgres:16` container       |
| CI (GitHub Actions)   | build + Playwright    | Vitest + Supertest          | Testcontainers `postgres:16`  |
| Production (Phase 11) | Netlify (SPA + proxy) | Render (Docker image, GHCR) | Neon Postgres 16              |

Schema changes travel **only** as versioned migrations in Git (drizzle-kit). See
[handbook/03-database.md](handbook/03-database.md) "Moving the database between machines".

Toolchain: Node 24 target (`.nvmrc`), engines `>=22.12`, this laptop runs Node 23.6.1;
pnpm 12.31.0 pinned via `packageManager` ([ADR-0010](adr/0010-node-and-pnpm-versions.md)).

---

## 9. Build phases

| Phase | Deliverable                                                                          |
| ----- | ------------------------------------------------------------------------------------ |
| 0     | Repo foundation: workspace config, lint/format, docs skeleton, compose (this phase)  |
| 0b    | Verify container setup with Podman on the personal laptop                            |
| 1     | Walking skeleton: `/health` with DB check, web status page via proxy, CI file        |
| 2     | Schema, migrations, auth, RBAC, seed scripts                                         |
| 3     | Master data, CSV import, lookup, `<CodeInput>`, QR labels — ✅ done                  |
| 4     | Inventory core (ledger, balances, moves, adjustments) — ✅ done                      |
| 5     | Inbound (ASN → check-in → receive → putaway) — ✅ done                               |
| 6     | Outbound (order → allocate → pick → ship) — ✅ done                                  |
| 7     | Cycle counts (blind count, review, approve) — ✅ done                                |
| 8     | `/ops` operator view, camera QR scanning — ✅ done                                   |
| 9     | Dashboard (KPIs, SVG chart, demo history, volume measurement) — ✅ done              |
| 10    | Hardening (security review, load test, a11y, error paths, E2E, audit page) — ✅ done |
| 10b   | Row-Level Security in PostgreSQL (tenant isolation enforced by the database too)     |
| 11    | Push to GitHub + deploy (Netlify, Render, Neon)                                      |
| 12    | Demo readiness (seeded scenario, reset, rehearsal)                                   |

Each phase ends with a build-log entry in [`build-log/`](build-log/README.md).
