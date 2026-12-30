# WMS — Enterprise Data Flow

> **Goal:** explain how data moves through the whole system, from a click in the React UI,
> through the network, Express middleware and routes, services and the database, and back to the
> screen. First the architecture at enterprise level, then three real features traced step by
> step with file names from our code.
>
> Companion documents: [TECH_STACK_DEEP_DIVE.md](TECH_STACK_DEEP_DIVE.md) (what each tool is),
> [PROJECT_FEATURES_AND_DEMO_GUIDE.md](PROJECT_FEATURES_AND_DEMO_GUIDE.md) (what the features do),
> [docs/architecture.md](docs/architecture.md) (the design), and each phase's build log in
> [docs/build-log/](docs/build-log/README.md) (a Mermaid diagram per feature).

---

## Contents

1. [The system at a glance](#1-the-system-at-a-glance)
2. [Deployment view: local today, cloud in Phase 11](#2-deployment-view-local-today-cloud-in-phase-11)
3. [The layers and their single responsibilities](#3-the-layers-and-their-single-responsibilities)
4. [Browser side: how a click becomes an HTTP request](#4-browser-side-how-a-click-becomes-an-http-request)
5. [Server side: the Express pipeline, checkpoint by checkpoint](#5-server-side-the-express-pipeline-checkpoint-by-checkpoint)
6. [Inside a module: routes → service → repository → posting](#6-inside-a-module-routes--service--repository--posting)
7. [The database layer: transactions, locks, the ledger](#7-the-database-layer-transactions-locks-the-ledger)
8. [The way back: response, cache update, re-render](#8-the-way-back-response-cache-update-re-render)
9. [Trace 1 — Receiving goods at the dock (a write that moves stock)](#9-trace-1--receiving-goods-at-the-dock-a-write-that-moves-stock)
10. [Trace 2 — Allocating an order while others compete for the same stock](#10-trace-2--allocating-an-order-while-others-compete-for-the-same-stock)
11. [Trace 3 — Signing in, and the silent token refresh](#11-trace-3--signing-in-and-the-silent-token-refresh)
12. [Read path example: the dashboard](#12-read-path-example-the-dashboard)
13. [The error path: how failures travel back](#13-the-error-path-how-failures-travel-back)
14. [Cross-cutting concerns](#14-cross-cutting-concerns)
15. [Data model map](#15-data-model-map)
16. [How the flow changes at 1,000 clients](#16-how-the-flow-changes-at-1000-clients)
17. [Quick reference: where to look for each step](#17-quick-reference-where-to-look-for-each-step)

---

## 1. The system at a glance

```
                              ┌───────────────────────────────────────────────┐
                              │                 USERS                         │
                              │ Manager (desktop) · Operator (phone /ops)     │
                              │ Viewer (client's staff) · Admin               │
                              └───────────────────────┬───────────────────────┘
                                                      │ HTTPS (Phase 11) / http://localhost today
                                                      ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│ PRESENTATION TIER — React SPA (apps/web)                                                    │
│  Screens (features/*) → hooks (features/*/api.ts, TanStack Query) → apiFetch (lib/api-client)│
│  Shared Zod schemas validate forms and every response                                       │
└───────────────────────────────────────────┬─────────────────────────────────────────────────┘
                                            │ same-origin  /api/v1/*  (JSON, Bearer token, cookie)
                                            ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│ EDGE — Vite dev proxy today · Netlify proxy (prod) · nginx in the container image           │
│  Serves static files with security headers + CSP; forwards /api/* to the API                │
└───────────────────────────────────────────┬─────────────────────────────────────────────────┘
                                            ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│ APPLICATION TIER — Express 5 API (apps/api), a modular monolith                             │
│  Middleware pipeline: log+request id → headers → CORS → JSON → cookies → rate limit         │
│     → authenticate → per-user limit → requirePermission → validate → idempotency            │
│  Modules: auth · org · masterdata · inventory · inbound · outbound · tasks · counts ·       │
│           dashboard · audit · client-errors · health                                        │
│  Each module: routes → service (rules, transactions) → repository (SQL, org_id filter)      │
│  Single stock write path: inventory.posting.ts → postMovement()                             │
└───────────────────────────────────────────┬─────────────────────────────────────────────────┘
                                            │ pg connection pool (10), statement timeout 15 s
                                            ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│ DATA TIER — PostgreSQL 16                                                                    │
│  Tenant-scoped tables (org_id) · ledger (append-only) + balances · audit_log ·               │
│  idempotency_keys · CHECK constraints · row locks · indexes                                 │
└─────────────────────────────────────────────────────────────────────────────────────────────┘

 Observability: pino JSON logs with requestId/userId/orgId on every line · browser crash reports
 → POST /client-errors → same logs · health probes /health/live, /health/ready
```

**One sentence:** a **stateless** API (any instance can serve any request) sits between a
**static** React app and **one source of truth** in PostgreSQL, and every request carries a
**tenant** and a **request id** from the first line of the log to the last.

## 2. Deployment view: local today, cloud in Phase 11

```
 TODAY (this laptop)                                   PHASE 11 (planned)
 ────────────────────                                  ───────────────────
 Browser ──▶ http://localhost:5173                     Browser ──▶ https://<app>.netlify.app
             Vite dev server                                       Netlify CDN (static files)
             │  /api/* proxy                                       │  /api/* proxy (same origin)
             ▼                                                     ▼
             http://localhost:3000                                 https://<api>.onrender.com
             Express (tsx watch)                                   Express in a Docker image
             │                                                     │  (built by CI, from GHCR)
             ▼                                                     ▼
             PostgreSQL 16 :5435                                   Neon PostgreSQL 16
             wms_dev (yours) · wms_test (tests)                    (managed, backups)
```

The **same-origin proxy** is the key architectural trick
([ADR-0007](docs/adr/0007-hosting-and-same-origin-proxy.md)): the browser only ever talks to its
own origin (`/api/v1/...`), so the code contains no API host name, CORS stays strict, and the
refresh cookie can be `SameSite=Strict`.

## 3. The layers and their single responsibilities

| #   | Layer                | Where                                                | Owns                                                                  | Never does             |
| --- | -------------------- | ---------------------------------------------------- | --------------------------------------------------------------------- | ---------------------- |
| 1   | Screen (component)   | `apps/web/src/features/*/*-page.tsx`, `*-screen.tsx` | what the user sees, local form state                                  | talk HTTP directly     |
| 2   | Data hook            | `apps/web/src/features/*/api.ts`                     | query keys, caching, invalidation, idempotency key passing            | render UI              |
| 3   | API client           | `apps/web/src/lib/api-client.ts`                     | token, JSON, errors → `ApiError`, response validation, silent refresh | know business meaning  |
| 4   | Edge / proxy         | `vite.config.ts` (dev), Netlify / nginx (prod)       | static files, headers, forwarding `/api`                              | business logic         |
| 5   | Middleware           | `apps/api/src/middleware/*`                          | identity, permission, input shape, exactly-once, limits, logging      | business rules         |
| 6   | Route handler        | `apps/api/src/modules/*/*.routes.ts`                 | map HTTP ↔ one service call; status code                              | rules, SQL             |
| 7   | Service              | `apps/api/src/modules/*/*.service.ts`                | business rules, state machines, transactions, audit                   | know about `req`/`res` |
| 8   | Repository / posting | `*.repository.ts`, `inventory.posting.ts`            | SQL via Drizzle, `org_id` filter, row locks; the one stock write path | decide rules           |
| 9   | Database             | PostgreSQL                                           | durability, constraints, locks, isolation                             | —                      |

The **contract** that binds 1–3 to 5–7 is `packages/shared` (Zod schemas, error codes,
permissions).

## 4. Browser side: how a click becomes an HTTP request

```
 ┌──────────────┐  onSubmit   ┌────────────────────────┐  mutateAsync / useQuery   ┌──────────────────────┐
 │  Component   │ ──────────▶ │ 1. Zod safeParse (form) │ ───────────────────────▶ │ TanStack Query        │
 │ (button,     │             │    errors under fields  │                           │ queryKey / mutationFn │
 │  form, scan) │             └────────────────────────┘                           └──────────┬───────────┘
 └──────────────┘                                                                             │
                                                                                              ▼
                       ┌───────────────────────────────────────────────────────────────────────────────┐
                       │ apiFetch(path, { schema, method, body, headers })   lib/api-client.ts         │
                       │  • Authorization: Bearer <access token from memory (session-store)>           │
                       │  • Content-Type: application/json, Accept: application/json                   │
                       │  • Idempotency-Key: <uuid> for stock / workflow commands                      │
                       │  • credentials: same-origin (browser adds the refresh cookie ONLY on /auth/*) │
                       └─────────────────────────────────────┬─────────────────────────────────────────┘
                                                             │ fetch('/api/v1/...')
                                                             ▼
                                                   Vite / Netlify proxy → API
```

Important browser-side rules:

- **Validate twice:** the form validates with the shared Zod schema for instant feedback; the API
  validates again with the **same** schema because the browser can't be trusted.
- **One key per user action:** commands that change stock carry an `Idempotency-Key`
  (`crypto.randomUUID()`), kept until the action **succeeds**, so a retry after a network error is
  the same action.
- **Queries vs mutations:** reads are `useQuery` (cached under a key like
  `['asns','detail',id]`), changes are `useMutation`.
- **Token in memory only:** never in localStorage; the long-lived refresh token is an httpOnly
  cookie the page's JavaScript can't read.

## 5. Server side: the Express pipeline, checkpoint by checkpoint

Every request flows top to bottom through `apps/api/src/app.ts`. A checkpoint either passes the
request on (`next()`) or stops it with an error that jumps straight to the error handler.

```
 incoming HTTP request
        │
        ▼
 ┌─────────────────────────────────────────────────────────────────────────────────────────┐
 │ 1  httpLogger              middleware/http-logger.ts                                     │
 │    • assigns requestId (reuses a safe X-Request-Id) → response header X-Request-Id       │
 │    • req.log = child logger; access log line when the response finishes                 │
 ├─────────────────────────────────────────────────────────────────────────────────────────┤
 │ 2  securityHeaders (helmet) · corsPolicy        middleware/security.ts                   │
 ├─────────────────────────────────────────────────────────────────────────────────────────┤
 │ 3  express.json({limit:'1mb'}) · cookieParser                                           │
 ├─────────────────────────────────────────────────────────────────────────────────────────┤
 │ 4  /health/*  → probes (no limit, no auth) ─────────────────────────────▶ response       │
 ├─────────────────────────────────────────────────────────────────────────────────────────┤
 │ 5  /api/v1 router:  apiRateLimit (per IP, 1200/min)            ── over → 429            │
 │      /health, /auth/login (+ login limits per IP and IP+email), /auth/refresh, /logout   │
 │      /client-errors (public, 20/min per IP)                                              │
 ├─────────────────────────────────────────────────────────────────────────────────────────┤
 │ 6  requireAuth = authenticated(authenticate, userRateLimit)                              │
 │    • authenticate: verify JWT signature + expiry (jose, no DB)  ── bad → 401             │
 │      res.locals.auth = { userId, orgId, role, permissions }; logger gains userId/orgId   │
 │    • userRateLimit: 300/min per user                             ── over → 429           │
 ├─────────────────────────────────────────────────────────────────────────────────────────┤
 │ 7  module router (e.g. inboundRoutes)                                                    │
 │    • requirePermission('inbound:receive')                        ── missing → 403        │
 │    • validate({ params, body, query }) with shared Zod schemas   ── bad → 400 + fields   │
 │    • idempotency (stock/workflow commands)                       ── replay → stored resp │
 │                                                                     reuse → 422          │
 │                                                                     in progress → 409    │
 │    • handler → service → repository → PostgreSQL                                         │
 ├─────────────────────────────────────────────────────────────────────────────────────────┤
 │ 8  notFound → 404 problem+json                                                          │
 ├─────────────────────────────────────────────────────────────────────────────────────────┤
 │ 9  errorHandler (always last) → RFC 9457 application/problem+json                        │
 │    { type, title, status, code, detail, errors[], requestId }; 5xx logged at error,      │
 │    503 at warn; stack traces never leave the server                                      │
 └─────────────────────────────────────────────────────────────────────────────────────────┘
```

**Why this order matters:**

- The logger is first so even a request rejected at step 5 has a request id.
- Authentication runs **per module mount** (not router-wide), so an unknown URL is a clean 404,
  not a misleading 401.
- Permission is checked **before** validation (a viewer gets 403 even with an empty body), and
  idempotency runs **after** both, so a request that isn't allowed or isn't valid never claims a
  key.
- A test (`middleware/route-guards.test.ts`) walks every route and fails if one lacks
  `authenticate` + a permission guard (except a short, documented public list).

## 6. Inside a module: routes → service → repository → posting

```
  inbound.routes.ts                 inbound.service.ts                      inbound.repository.ts
  ─────────────────                 ──────────────────                      ─────────────────────
  receiveGoods(req,res)             receive(ctx, id, input)                 lockAsn(tx, orgId, id)
   │ validated(res) → params, body   │ tenantOf(ctx) → orgId, userId         findAsnLineByItem(...)
   │ requestContext(req,res) → ctx   │ commandTx(db, ctx, 201, async tx => { insertReceiptLine(...)
   │                                 │   lockAsn                ───────────▶ updateAsn(...)
   └─▶ service.receive(ctx,...)      │   assertStatus                        loadAsn(...)
       res.status(201).json(asn)     │   choose dock or quarantine           (all WHERE org_id = $orgId)
                                     │   postMovement(tx, ctx, RECEIPT) ───▶ inventory.posting.ts
                                     │   insertReceiptLine, updateAsn          (locks, ledger, balances)
                                     │   return loadAsn(...)
                                     │ })  → COMMIT (+ stored idempotent response)
```

The **RequestContext** (`lib/request-context.ts`) is the only thing a service knows about the
request: `requestId`, `ip`, `userAgent`, `log`, `auth` (user, org, role, permissions) and the
`idempotencyKey`. That's why services can be unit-tested and reused by future background workers
without HTTP.

## 7. The database layer: transactions, locks, the ledger

```
 withTx(db, fn)  →  BEGIN (READ COMMITTED)
   │
   ├─ SELECT … FROM asns WHERE org_id=$1 AND id=$2 FOR UPDATE        ← 1st lock: the document
   │
   ├─ postMovement():
   │    SELECT … FROM locations WHERE org_id=$1 AND id IN (…) FOR SHARE   ← bins can't be deactivated
   │    SELECT … FROM items     WHERE org_id=$1 AND id IN (…) FOR SHARE   ← items too
   │    INSERT … inventory_balances ON CONFLICT DO NOTHING                 ← create row if missing
   │    SELECT … FROM inventory_balances … ORDER BY location_id, item_id FOR UPDATE
   │                                     ↑ fixed global order → no deadlocks
   │    (check: on_hand + delta ≥ allocated, else 422 INSUFFICIENT_STOCK)
   │    INSERT INTO inventory_transactions (…, qty_delta, balance_after, …)   ← ledger (append-only)
   │    UPDATE inventory_balances SET on_hand=…, allocated=…                  ← running total
   │
   ├─ INSERT INTO receipt_lines …  ·  UPDATE asns SET status, version+1 …
   ├─ INSERT INTO audit_log …       (where the service audits)
   ├─ UPDATE idempotency_keys SET status='completed', response=…        (commandTx)
   │
 COMMIT   ← all of the above become visible together, or (on any error) ROLLBACK: none of it
```

Guarantees, and where they come from:

| Guarantee                                   | Mechanism                                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------------------- |
| Ledger and balance always agree             | same transaction in `postMovement`; `/inventory/reconcile` verifies                   |
| Stock never negative / never below reserved | app check with a human sentence **and** database `CHECK` constraints as a last line   |
| Two people can't take the same units        | `SELECT … FOR UPDATE` on balance rows; the second waits, then sees the new number     |
| No deadlocks between movements              | every caller locks balances in `(location_id, item_id)` order                         |
| A retried command applies once              | `idempotency_keys` row claimed before, completed inside the same transaction          |
| Tenant isolation                            | every repository query has `WHERE org_id = $orgId` (from the token); RLS in Phase 10b |
| Editing races on master data                | `version` column (optimistic concurrency) → 409 "changed by someone else"             |
| Slow queries can't hang the API             | `statement_timeout` (15 s) → 503 `DATABASE_TIMEOUT` + Retry-After                     |

## 8. The way back: response, cache update, re-render

```
 PostgreSQL COMMIT
      │
 service returns the updated object (e.g. the whole ASN)
      │
 route: res.status(201).json(asn)        → pino access log: status 201, ms, requestId, userId, orgId
      │
 proxy → browser
      │
 apiFetch: res.ok → AsnSchema.safeParse(json)  ── mismatch → ApiError INVALID_RESPONSE
      │
 useMutation onSuccess: queryClient.setQueryData(['asns','detail',id], asn)   ← no extra GET
      │           onSettled: invalidateQueries(['asns']), (['inventory']), (['tasks'])
      │                       → any mounted screen showing those refetches in the background
      ▼
 React re-renders only the components whose data changed → toast "Received 9 × SKU-100 GOOD → DOCK-01"
```

---

## 9. Trace 1 — Receiving goods at the dock (a write that moves stock)

**Scenario:** the operator receives **9 × SKU-100, condition Good** on **ASN-1001**, which is
already checked in at **DOCK-01**.

### 9.1 The whole journey

```
 OPERATOR                     BROWSER (apps/web)                          API (apps/api)                                  POSTGRESQL
 ────────                     ──────────────────                          ──────────────                                  ──────────
 types qty 9, Good,
 presses "Receive"
      │
      ▼
 ReceivePanel.submit()  [features/inbound/receive-panel.tsx]
  ├ ReceiveSchema.safeParse({itemId, qty:9, condition:'GOOD', note})  (shared Zod)
  ├ command.mutateAsync({kind:'receipts', key, body})
      │
      ▼
 useAsnCommand(id).mutationFn  [features/inbound/api.ts]
  └ apiFetch('/asns/<id>/receipts', {method:'POST', body,
       headers:{'Idempotency-Key': key}, schema: AsnSchema})
      │
      ▼
 POST /api/v1/asns/<id>/receipts ───────────────▶ proxy ───────────────▶ httpLogger (requestId R)
                                                                         helmet, cors, json, cookies
                                                                         apiRateLimit (IP)
                                                                         authenticate (JWT → orgId, userId, role)
                                                                         userRateLimit
                                                                         requirePermission(inbound:receive)
                                                                         validate(IdParams, ReceiveSchema)
                                                                         idempotency: claim key ───────────────────▶ INSERT idempotency_keys
                                                                                                                      (status in_progress)
                                                                         receiveGoods → service.receive(ctx,id,body)
                                                                           commandTx: BEGIN ───────────────────────▶ BEGIN
                                                                           lockAsn ─────────────────────────────────▶ SELECT asns … FOR UPDATE
                                                                           assertStatus(ARRIVED|RECEIVING)
                                                                           findAsnLineByItem ───────────────────────▶ SELECT asn_lines
                                                                           destination = dock (GOOD)
                                                                           postMovement(RECEIPT, DOCK-01, +9) ──────▶ lock bins/items FOR SHARE
                                                                                                                      lock balance FOR UPDATE
                                                                                                                      INSERT inventory_transactions
                                                                                                                      UPDATE inventory_balances (0→9)
                                                                           insertReceiptLine ───────────────────────▶ INSERT receipt_lines
                                                                           updateAsn(ARRIVED→RECEIVING) ────────────▶ UPDATE asns (version+1)
                                                                           loadAsn ─────────────────────────────────▶ SELECT asn + lines + receipts
                                                                           completeIdempotencyKey(201, asn) ────────▶ UPDATE idempotency_keys
                                                                           COMMIT ──────────────────────────────────▶ COMMIT
                                                                         res.status(201).json(asn)
 ◀──────────────────────────────────────────────────────── 201 + X-Request-Id: R
      │
 apiFetch: AsnSchema.safeParse ✓
 onSuccess: setQueryData(['asns','detail',id], asn)
 onSettled: invalidate ['asns'], ['inventory'], ['tasks']
 ReceivePanel: toast "Received 9 × SKU-100 GOOD → DOCK-01", new key, clear qty
      │
      ▼
 Screen shows the line at 9 / 10, status Receiving. Stock page (if open) refetches: DOCK-01 = 9.
```

### 9.2 Step by step with the code

| #   | Where                                     | What happens                                                                                                                                                       | Why                                                            |
| --- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| 1   | `receive-panel.tsx` `submit()`            | Builds `{itemId, qty, condition, note}` and checks it with `ReceiveSchema`                                                                                         | Instant field errors ("Whole units only") without a round trip |
| 2   | same                                      | Calls `command.mutateAsync({ kind: 'receipts', key, body })`; `key` was created with `newKey()` when the panel opened                                              | One Idempotency-Key per user action                            |
| 3   | `features/inbound/api.ts` `useAsnCommand` | `commandRequest` maps the command to `POST /asns/:id/receipts` and adds the `Idempotency-Key` header                                                               | All ASN commands share one mutation hook                       |
| 4   | `lib/api-client.ts` `apiFetch` → `send`   | Adds `Authorization: Bearer …`, JSON body, `fetch('/api/v1/asns/…/receipts')`                                                                                      | One door to the API                                            |
| 5   | Vite proxy (`vite.config.ts`)             | Forwards `/api/*` to `localhost:3000`                                                                                                                              | Same origin                                                    |
| 6   | `middleware/http-logger.ts`               | Request id R; logger bound to it                                                                                                                                   | Traceability                                                   |
| 7   | `middleware/security.ts`                  | Headers, CORS, per-IP rate limit                                                                                                                                   | Protection                                                     |
| 8   | `middleware/authenticate.ts`              | Verifies the JWT, sets `res.locals.auth` (orgId comes **from the token**)                                                                                          | Identity and tenant can't be forged by editing the request     |
| 9   | `require-permission.ts`                   | `inbound:receive` present for operator? yes                                                                                                                        | Role check on the server                                       |
| 10  | `validate.ts`                             | `IdParamsSchema` + `ReceiveSchema` (same schema as step 1) → `res.locals.validated`                                                                                | Never trust the browser                                        |
| 11  | `middleware/idempotency.ts`               | Hashes `userId + method + path + body`, claims the key in `idempotency_keys`                                                                                       | A retry replays the stored 201 instead of receiving twice      |
| 12  | `inbound.routes.ts` `receiveGoods`        | `service.receive(requestContext(req,res), id, body)`                                                                                                               | Thin handler                                                   |
| 13  | `inbound.service.ts` `receive`            | `commandTx` opens a transaction; `lockAsn` (`FOR UPDATE`) so two receivers on the same ASN take turns; `assertStatus` (only ARRIVED / RECEIVING)                   | Business rules in one place                                    |
| 14  | same                                      | Item must be on the ASN, else 422 `ITEM_NOT_ON_ASN` "SKU-300 is not on ASN-1001…"                                                                                  | Clear rule violations                                          |
| 15  | same                                      | GOOD → the ASN's dock bin; DAMAGED → the warehouse's QUARANTINE bin                                                                                                | Damaged goods are isolated immediately                         |
| 16  | `inventory.posting.ts` `postMovement`     | Validates bins/items (FOR SHARE), locks the balance (FOR UPDATE, fixed order), computes 0 + 9 = 9, inserts the ledger row (`balance_after` 9), updates the balance | The **only** code that changes stock                           |
| 17  | `inbound.repository.ts`                   | `insertReceiptLine` (with `movementId` and `receivedBy`), `updateAsn` (status RECEIVING on the first receipt, version + 1)                                         | Document trail linked to the ledger                            |
| 18  | `lib/command-tx.ts`                       | Stores `(201, asn)` under the idempotency key in the **same** transaction, then COMMIT                                                                             | A replay returns exactly what really happened                  |
| 19  | route                                     | `res.status(201).json(asn)`                                                                                                                                        | Whole updated ASN: no extra GET needed                         |
| 20  | `api-client.ts` `parse`                   | `AsnSchema.safeParse`                                                                                                                                              | Contract enforced on the way back too                          |
| 21  | `api.ts` `onSuccess` / `onSettled`        | Writes the ASN into the cache; invalidates ASN, inventory and task queries                                                                                         | Every open screen becomes consistent                           |
| 22  | `receive-panel.tsx`                       | Toast, fresh key, cleared quantity                                                                                                                                 | Ready for the next scan                                        |

### 9.3 What if…

| Situation                                                            | Path taken                                                                                                 | User sees                                                           |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Wi-Fi drops after the server committed but before the answer arrived | Retry with the **same key** → step 11 finds a completed key → replays 201 with `Idempotent-Replayed: true` | Normal success, received once                                       |
| Retry while the first request is still running                       | Step 11 → 409 `IDEMPOTENCY_IN_PROGRESS`, Retry-After 2                                                     | "Still processing…"                                                 |
| ASN already Received                                                 | Step 13 → 422 `ASN_INVALID_STATE`                                                                          | Message under the panel                                             |
| Viewer tries                                                         | Step 9 → 403                                                                                               | "You don't have permission…"                                        |
| qty = 0                                                              | Step 1 (browser) or step 10 (server) → 400 with `body.qty`                                                 | Error under Quantity                                                |
| Deadlock / timeout in the DB                                         | Step 16 → `translateTransientError` → 503 + Retry-After; key released                                      | Automatic retry after the wait; "The server is busy" if it persists |

## 10. Trace 2 — Allocating an order while others compete for the same stock

**Scenario:** the manager presses **Allocate stock** on **SO-5001** (2 × SKU-100). At the same
moment another manager allocates a different order for SKU-100, and an operator moves SKU-100
out of A-01-02. Only 9 units exist in A-01-02.

### 10.1 The flow

```
 Manager clicks "Allocate stock"  (features/outbound/order-detail-page.tsx)
        │
 useOrderCommand → apiFetch POST /api/v1/orders/<id>/allocate   (Idempotency-Key)
        │
 middleware: authenticate → requirePermission(outbound:manage) → validate → idempotency
        │
 outbound.service.ts  allocate(ctx, id)
   commandTx ─▶ BEGIN
   │
   ├─ lockOrder (SELECT orders … FOR UPDATE)            ← the same order can't be allocated twice at once
   ├─ assertStatus(OPEN | PARTIALLY_ALLOCATED)
   ├─ lines still missing qty   (orderedQty − allocatedQty)
   ├─ allocationCandidates(warehouse, items)            ← bins holding the items, home bin first (no locks yet)
   ├─ lockStock(candidates)  ── inventory.posting.ts
   │     SELECT inventory_balances … ORDER BY location_id, item_id FOR UPDATE
   │     ▲
   │     │  ◀── Transaction B (other order, same bin) WAITS HERE until we commit
   │     │  ◀── Transaction C (operator's move out of A-01-02) WAITS HERE too
   │
   ├─ for each line: take = min(available, missing) from each candidate, in order
   │     available = on_hand − allocated   ← trustworthy ONLY because we hold the lock
   ├─ none possible → 422 NOTHING_TO_ALLOCATE "No stock is available for SO-5001 yet…"
   ├─ reserveStock(+2 allocated on A-01-02)   ← no ledger row: a reservation is a promise, not a move
   ├─ insertAllocations(order line, bin, qty)
   ├─ updateOrder(status ALLOCATED or PARTIALLY_ALLOCATED)
   ├─ audit('allocated', {reserved, short})  → audit_log
   └─ completeIdempotencyKey → COMMIT
        │
        ├──▶ B wakes up, re-reads: available is now 7 → takes what's left, or gets 422
        └──▶ C wakes up: on hand 9, allocated 2 → may move at most 7, else 422
                 "Only 7 SKU-100 available in A-01-02 (9 on hand, 2 allocated to orders); can't remove 8."
        │
 200 { order with reservations }  → setQueryData(order) → invalidate ['orders'], ['inventory'], ['tasks']
        │
 Screen: status Allocated, Reservations table "A-01-02 × 2"; Stock page: on hand 9, allocated 2, available 7
```

### 10.2 Why the design is correct under concurrency

```
 Time ─────────────────────────────────────────────────────────────────────────────▶
 Tx A (SO-5001)   BEGIN ─ lock order ─ LOCK balance(A-01-02,SKU-100) ─ reserve 2 ─ COMMIT
 Tx B (SO-5002)   BEGIN ─ lock order ─ LOCK balance(A-01-02,SKU-100) ·····wait·····▶ read avail 7 ─ reserve ─ COMMIT
 Tx C (move 8)    BEGIN ─ lock bins (SHARE) ─ LOCK balance(A-01-02,SKU-100) ··wait··▶ 9−8 < 2 ─ 422 ─ ROLLBACK
```

- **Find without locks, then lock in a global order, then re-read**: candidates are looked up
  cheaply, but the decision uses numbers read **while holding the lock**.
- **The same lock order everywhere** (`location_id, item_id`, in `lockStock`, `reserveStock`,
  `postMovement`) means transactions queue up instead of deadlocking.
- **One rule in one function:** `on_hand ≥ allocated` is enforced by `postMovement` /
  `reserveStock` for every caller (receipts, moves, picks, counts, adjustments), plus a database
  `CHECK` constraint as a last line.
- **Proven by measurement:** the load test (`scripts/load-test.mjs`, race scenario) fires 30
  simultaneous requests for the last 5 units: exactly 5 succeed, 25 get `INSUFFICIENT_STOCK`, and
  the reconcile check confirms ledger = balances.

### 10.3 What happens next in the order's life (same patterns)

| Step    | Endpoint                                 | Stock effect (all through `postMovement`)                               |
| ------- | ---------------------------------------- | ----------------------------------------------------------------------- |
| Release | `POST /orders/:id/release`               | none; creates PICK tasks (one per reserved bin)                         |
| Pick    | `POST /tasks/:id/complete` (pick screen) | `PICK`: A-01-02 −2 on hand / −2 allocated; STAGING +2 / +2 allocated    |
| Ship    | `POST /orders/:id/ship`                  | `SHIP`: STAGING −2 / −2 allocated; shipment row with carrier + tracking |

## 11. Trace 3 — Signing in, and the silent token refresh

### 11.1 Sign-in

```
 LoginPage (features/auth/login-page.tsx)
   form: email + password  (LoginRequestSchema)
        │
 apiFetch('/auth/login', { method:'POST', auth:false, body, schema: AuthResponseSchema })
        │
 POST /api/v1/auth/login
   httpLogger → helmet → cors → json → cookies → apiRateLimit
   loginRateLimit:  per IP (30 failures/15 min) → per IP+email (10 failures/15 min)   ── over → 429
   validate(LoginRequestSchema)
        │
 auth.controller.ts login → auth.service.ts login(input, ctx)
   ├─ findUserByEmail ───────────────────────────────────────────────▶ SELECT users
   │    unknown email → passwordGate.run(burnPasswordCheck)   (same timing as a real check)
   │                    audit 'auth.login.failed' → 401 INVALID_CREDENTIALS
   ├─ passwordGate.run(verifyPassword(hash, password))   argon2id, max 4 at once, queue 50 → else 503
   │    wrong → audit failed → 401 INVALID_CREDENTIALS ("Invalid email or password.")
   ├─ findMembershipsForUser ────────────────────────────────────────▶ SELECT memberships ⋈ organizations
   │    several orgs & no code → 422 ORGANIZATION_REQUIRED (form shows "Organization code")
   ├─ withTx:
   │    insertRefreshToken (hash only, family id, expiry 7 d, ip, user agent) ─▶ INSERT refresh_tokens
   │    touchLastLogin ─────────────────────────────────────────────────▶ UPDATE users
   │    audit 'auth.login.succeeded' ───────────────────────────────────▶ INSERT audit_log
   │   COMMIT
   └─ signAccessToken {userId, orgId, role, sessionId}  (jose, HS256, 15 min)
        │
 controller: Set-Cookie wms_rt=<refresh>; HttpOnly; Secure(prod); SameSite=Strict; Path=/api/v1/auth
             Cache-Control: no-store
             200 { user, organization, role, permissions[], accessToken, expiresIn }
        │
 apiFetch validates → sessionStore.set({ status:'authenticated', session, accessToken })  (memory only)
        │
 Router: operator → /ops ; others → /  (dashboard)
 UI uses session.permissions to show/hide buttons (the API still enforces every one)
```

### 11.2 Every later request

```
 apiFetch → Authorization: Bearer <accessToken>
 authenticate: verify signature + expiry (no DB lookup, microseconds)
   → res.locals.auth = { userId, orgId, role, permissions = permissionsForRole(role) }
   → every repository call uses tenantOf(ctx).orgId in WHERE org_id = …
```

### 11.3 Silent refresh when the 15-minute token expires

```
 apiFetch GET /inventory/balances ──▶ 401 { code: TOKEN_EXPIRED }
        │
 refreshAccessToken()   (single-flight in the tab + Web Lock across tabs)
        │
 POST /api/v1/auth/refresh      (browser attaches cookie wms_rt: Path=/api/v1/auth only)
   auth.service refresh:
     withTx: find token by hash FOR UPDATE → valid, not revoked, not expired?
        ├─ yes → re-check the user is still active and still a member (role read fresh)
        │        revoke old row, insert NEW refresh token (same family) → new access token
        │        Set-Cookie: new wms_rt   (rotation: every refresh token works once)
        └─ already rotated (reuse) → revoke the WHOLE family + audit 'auth.refresh.reuse_detected'
             → 401 SESSION_EXPIRED   (someone replayed a stolen cookie: thief and user are signed out)
     The transaction RETURNS the outcome and the error is thrown after COMMIT, so the family
     revocation is never rolled back by the error that reports it.
        │
 apiFetch retries GET /inventory/balances with the new token ──▶ 200
 The user noticed nothing.
```

On page load, `AuthProvider` (`features/auth/auth-provider.tsx`) calls `refreshAccessToken()`
once: a valid cookie restores the session without asking for the password again.

## 12. Read path example: the dashboard

```
 DashboardPage → useDashboard(warehouseId)   (refetch every 30 s, keep previous data)
   → GET /api/v1/dashboard?warehouseId=…
   → authenticate → requireAnyPermission(inventory|inbound|outbound|counts :read) → validate
   → dashboard.service summary(ctx):
        pick warehouse (404 if not this org's) · visibleSections(permissions)
        BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY      ← one consistent snapshot
          stock · accuracy · work · inbound · outbound · movements   (plain SQL, org_id filter,
          "today" in the warehouse time zone)
        COMMIT
   ← 200 + Cache-Control: private, max-age=10   (sections the role can't read are absent)
   → tiles, attention items, SVG chart
```

Read paths take **no row locks** and never write; they run in a snapshot so the tiles can't
contradict each other.

## 13. The error path: how failures travel back

```
 anywhere in middleware / service / repository
   throw new BusinessRuleError(INSUFFICIENT_STOCK, { detail, errors:[{path:'body.qty',…}] })
   or PostgreSQL raises (23505 duplicate, 40P01 deadlock, 57014 timeout, …)
        │   (Express 5 forwards async errors automatically; the transaction ROLLS BACK)
        ▼
 errorHandler (middleware/error-handler.ts)
   normalizeError: AppError as is · pg codes → translatePgError / translateTransientError · unknown → 500
   log: 5xx → error (with stack), 503 → warn, 4xx → info/warn; SQL parameters redacted
   idempotency: status ≥ 400 → key released (a retry can run)
        ▼
 HTTP response  Content-Type: application/problem+json
   { "type": "...", "title": "...", "status": 422, "code": "INSUFFICIENT_STOCK",
     "detail": "Only 7 SKU-100 available in A-01-02 …", "errors": [ … ], "requestId": "R" }
   + Retry-After for 429 / 503
        ▼
 apiFetch toApiError → ApiError { status, code, detail, fieldErrors, requestId, retryAfterSeconds }
        ▼
 TanStack Query: retry only transient codes (network, 503, 429), waiting Retry-After
        ▼
 Screen:
   field errors → under the inputs (forms)
   page load error → <ErrorPanel> (title per code, Try again if retryable, reference id R + Copy)
   NETWORK_ERROR → connection banner, probe every 5 s, refetch on recovery
   unexpected (5xx / INVALID_RESPONSE / render crash) → also POST /client-errors → API log (warn)
```

| Code family                                                                              | HTTP | Meaning                                        | Retry?                       |
| ---------------------------------------------------------------------------------------- | ---- | ---------------------------------------------- | ---------------------------- |
| `VALIDATION_FAILED`                                                                      | 400  | input shape wrong                              | fix input                    |
| `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS`, `SESSION_EXPIRED`             | 401  | identity                                       | refresh (expired) or sign in |
| `FORBIDDEN`                                                                              | 403  | role lacks permission                          | no                           |
| `NOT_FOUND`                                                                              | 404  | doesn't exist **or belongs to another tenant** | no                           |
| `CONFLICT`, `UNIQUE_VIOLATION`, version mismatch, `IDEMPOTENCY_IN_PROGRESS`              | 409  | concurrent change / duplicate                  | reload                       |
| `INSUFFICIENT_STOCK`, `*_INVALID_STATE`, `IDEMPOTENCY_KEY_REUSED`, `NUMBER_OUT_OF_RANGE` | 422  | business rule                                  | change the request           |
| `RATE_LIMITED`                                                                           | 429  | too many                                       | after Retry-After            |
| `INTERNAL`                                                                               | 500  | a bug                                          | report with request id       |
| `DATABASE_TIMEOUT`, `TRANSIENT_CONFLICT`, `SERVICE_UNAVAILABLE`                          | 503  | temporary                                      | yes, after Retry-After       |

## 14. Cross-cutting concerns

```
 ┌───────────────┬──────────────────────────────────────────────────────────────────────────────┐
 │ Identity      │ JWT verified per request (stateless) · refresh rotation with reuse detection │
 │ Authorization │ role → permissions (packages/shared/rbac.ts) · requirePermission per route   │
 │               │ · data-level rules in services (blind counts hide expected qty, void rights) │
 │ Tenancy       │ orgId from the token → every repository WHERE org_id · cross-tenant id → 404 │
 │ Validation    │ shared Zod schemas: browser forms, API input, API output, env config         │
 │ Exactly-once  │ Idempotency-Key on stock/workflow commands, stored in the same transaction   │
 │ Consistency   │ transactions · FOR UPDATE in a global order · CHECK constraints · version    │
 │ Audit         │ audit_log rows written inside the business transaction (who, what, when)     │
 │ Observability │ requestId in header, logs, errors and the UI · userId/orgId on every log line│
 │ Protection    │ rate limits (IP, user, sign-in) · password gate · helmet · CSP on the web app│
 │ Resilience    │ 503 + Retry-After for transient failures · client retries · paused mutations │
 │               │ offline · connection banner · task drafts in sessionStorage                  │
 │ Accessibility │ titles, focus management, skip link, contrast, axe tests                     │
 └───────────────┴──────────────────────────────────────────────────────────────────────────────┘
```

**Following one request across the system:** the error panel shows reference id `R` → search the
API logs for `"requestId":"R"` → every line of that request appears: access log, `goods received`,
`stock posted`, the error with its code, plus the user and organization. If the browser sent a
crash report, it carries the same `R`.

## 15. Data model map

```
 organizations ─┬─< memberships >── users ──< refresh_tokens
                │
                ├─< warehouses ─< locations (tree: zone › aisle › rack › level › BIN; type STORAGE/RECEIVING/QUARANTINE/STAGING/SHIPPING)
                ├─< items ─< item_barcodes          (items.home_location_id → locations)
                ├─< partners (SUPPLIER / CUSTOMER)
                │
                ├─< inventory_balances  (org, location, item) on_hand, allocated     ◀── current state
                ├─< inventory_transactions (ledger) movement_id, type, qty_delta,    ◀── history (append-only)
                │       balance_after, reason, reference, created_by
                │
                ├─< asns ─< asn_lines ─< receipt_lines ──▶ inventory_transactions.movement_id
                ├─< orders ─< order_lines ─< allocations (bin reservations) ; orders ─< shipments
                ├─< tasks (PUTAWAY / PICK / COUNT; from/to location, item, qty, status, assignee)
                ├─< counts ─< count_lines (expected snapshot, counted, attempt)
                │
                ├─< audit_log        (action, entity, actor, details, request id)
                ├─< org_sequences    (ASN / SO / CC number counters)
                └─< idempotency_keys (key, user, request hash, status, stored response)
 Every tenant table carries org_id → the tenant boundary.
```

## 16. How the flow changes at 1,000 clients

```
 Browser ─▶ CDN (static) ─▶ WAF / API gateway (TLS, per-tenant quotas, bot protection)
                              │
                              ▼
                         Load balancer
                   ┌──────────┼──────────┐
                   ▼          ▼          ▼
                API #1     API #2     API #N      (identical, stateless containers; autoscaled)
                   │          │          │        rate-limit counters + caches in Redis
                   └──────────┼──────────┘        workers for CSV, reports, emails (same services)
                              ▼
                       PgBouncer (connection pooling)
                              │
                 ┌────────────┴────────────┐
                 ▼                         ▼
          Primary PostgreSQL         Read replica(s) ← dashboard, reports
          (RLS by org_id, ledger
           partitioned by month)      Big tenants → their own database (same schema)

 Observability: OpenTelemetry traces (browser → API → DB), log platform, Sentry, alerts on p95/5xx
```

What **doesn't** change: the request path through middleware → service → repository →
`postMovement`, the contracts in `packages/shared`, the idempotency and locking rules. Scaling
adds boxes **around** the flow; it doesn't rewrite it. Details: [docs/handbook/11-scaling.md](docs/handbook/11-scaling.md).

## 17. Quick reference: where to look for each step

| Step                           | File                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| App root and providers         | `apps/web/src/app/app.tsx`, `main.tsx`                                                                             |
| Routes and guards (UI)         | `apps/web/src/app/router.tsx`, `features/auth/require-auth.tsx`                                                    |
| Server-state defaults, retries | `apps/web/src/app/query-client.ts`                                                                                 |
| HTTP client, refresh           | `apps/web/src/lib/api-client.ts`, `lib/session-store.ts`                                                           |
| Feature data hooks             | `apps/web/src/features/*/api.ts`                                                                                   |
| Error UI                       | `components/ui/error-panel.tsx`, `components/connection-banner.tsx`, `lib/error-text.ts`, `lib/error-reporting.ts` |
| Dev proxy                      | `apps/web/vite.config.ts`                                                                                          |
| Middleware order               | `apps/api/src/app.ts`                                                                                              |
| Request id, logging            | `apps/api/src/middleware/http-logger.ts`, `lib/logger.ts`                                                          |
| Auth, permissions              | `middleware/authenticate.ts`, `middleware/require-permission.ts`, `packages/shared/src/rbac.ts`                    |
| Input validation               | `middleware/validate.ts` + `packages/shared/src/*.ts`                                                              |
| Exactly-once                   | `middleware/idempotency.ts`, `lib/idempotency.ts`, `lib/command-tx.ts`                                             |
| Business rules                 | `apps/api/src/modules/*/*.service.ts`                                                                              |
| SQL                            | `apps/api/src/modules/*/*.repository.ts`, `db/schema/*.ts`                                                         |
| Stock changes                  | `apps/api/src/modules/inventory/inventory.posting.ts`                                                              |
| Transactions                   | `apps/api/src/db/client.ts` (`withTx`)                                                                             |
| Errors → HTTP                  | `middleware/error-handler.ts`, `lib/errors.ts`, `lib/pg-errors.ts`                                                 |
| Contracts                      | `packages/shared/src/`                                                                                             |
