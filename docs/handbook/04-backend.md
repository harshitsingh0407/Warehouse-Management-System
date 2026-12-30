# 04 — Backend: Node.js, Express 5, layers, errors, logging

> Goal: understand how the API is put together — how a request flows through middleware and
> layers, how configuration, errors and logs work, and why each piece is shaped this way.
> Written in Phase 1; every file referenced exists in `apps/api/src/`.

---

## 1. Express in one page

**Express** is a minimal HTTP framework for Node. Its whole model is: an **app** holds an
ordered list of **middleware** functions; each incoming request walks that list top to bottom.

```ts
app.use((req, res, next) => {
  /* ... */ next();
}); // middleware: do something, pass on
app.get('/health/live', (req, res) => {
  res.json({ status: 'ok' });
}); // route handler: answer
app.use((err, req, res, next) => {
  /* ... */
}); // error handler: 4 arguments
```

- `req` — the incoming request (method, url, headers, body…).
- `res` — the response you build (`res.status(201).json(...)`).
- `next()` — "I'm done, run the next middleware". `next(err)` — "skip to the error handler".
- A **Router** is a mini-app mounted at a path: `app.use('/api/v1', router)`.

**Express 5** (we use 5.3) matters for one big reason: if an `async` handler throws or its
promise rejects, Express 5 automatically forwards the error to the error handler. In Express 4
an unhandled rejection was silently lost (request hangs) unless every handler was wrapped.

**Why Express?** It is the most widely used Node HTTP framework: huge ecosystem (helmet, cors,
rate limit, pino-http all plug in), simple mental model, and everyone you hire knows it.
Alternatives: **Fastify** (faster, schema-first — a fine choice too), **NestJS** (opinionated,
Angular-style DI and decorators — heavier), **Hono** (edge runtimes). For an API whose time is
spent in Postgres, framework speed is not the bottleneck; clarity is.

---

## 2. Files and their single responsibility

```
apps/api/src/
├─ server.ts              process entry: config → logger → pool → app → listen → shutdown
├─ app.ts                 builds the Express app (middleware order, routes) — no listening
├─ config/env.ts          Zod-validated environment → typed Config (fail fast)
├─ db/pool.ts             PostgreSQL connection pool + ping
├─ lib/
│  ├─ logger.ts           pino root logger, redaction, pretty output in dev
│  ├─ errors.ts           AppError hierarchy (400/401/403/404/409/422/503)
│  ├─ pg-errors.ts        Postgres SQLSTATE → domain errors
│  └─ ids.ts              UUIDv7 ids
├─ middleware/
│  ├─ http-logger.ts      request id + access log (pino-http)
│  ├─ security.ts         helmet, CORS, rate limit
│  ├─ validate.ts         Zod validation of params/query/body
│  ├─ not-found.ts        404 for unmatched routes
│  └─ error-handler.ts    the ONE place errors become HTTP responses
├─ modules/
│  └─ health/             routes → controller → service (first module)
└─ test/                  test setup + helpers
```

**`app.ts` vs `server.ts`** — `createApp()` only _builds_ the app from dependencies passed in
(config, logger, a `pingDatabase` function). `server.ts` creates the _real_ dependencies and
calls `listen`. Tests call `createApp()` with fakes and drive it in memory with Supertest — no
port, no real database needed for unit tests. This is **dependency injection** without a
framework: plain function arguments.

---

## 3. The request pipeline (order matters)

From [`app.ts`](../../apps/api/src/app.ts):

```mermaid
flowchart TD
  A[Incoming request] --> B["httpLogger<br/>request id + access log"]
  B --> C["helmet<br/>security headers"]
  C --> D["cors<br/>allowed origins"]
  D --> E["express.json limit 1mb<br/>parse body"]
  E --> E2["cookieParser<br/>(refresh cookie, /api/v1/auth only)"]
  E2 --> F{path}
  F -->|/health/*| G["health probes<br/>no rate limit, no auth"]
  F -->|/api/v1/*| H["rate limit"] --> H2{route}
  H2 -->|/auth/*| I1["auth routes<br/>login: stricter limit + validate"]
  H2 -->|/org/* …| I2["authenticate (JWT → orgId)<br/>→ requirePermission → module"]
  F -->|anything else| J[notFound → 404]
  G & I & J --> K["errorHandler<br/>problem+json"]
```

Why this order:

1. **Request id + logger first** — even a request rejected by CORS or the rate limiter gets an
   id and a log line.
2. **Security headers before anything can respond.**
3. **Body parsing with a size cap** — a 2 GB JSON body is rejected (413) instead of exhausting
   memory.
4. **Health probes before the rate limiter** — Render/Docker poll every few seconds; they must
   never be throttled, and they never need auth.
5. **`authenticate` per protected mount** (`api.use('/org', requireAuth, orgRoutes)`), not
   router-wide: each module states its guard, and unknown URLs stay a clean 404 rather than a
   misleading 401. Details: [chapter 05](05-auth-rbac.md).
6. **`notFound` after all routes, `errorHandler` last** — Express identifies error handlers by
   their 4 arguments and only reaches them via `next(err)` or a throw.

### Request id — tracing one request

[`http-logger.ts`](../../apps/api/src/middleware/http-logger.ts) gives every request an id:

- If the caller (e.g. a proxy) sent a safe `X-Request-Id`, reuse it — one id across hops.
- Otherwise generate a UUIDv7.
- Echo it in the response header, attach it to every log line (`req.log`), and include it in
  every error body. A user reporting "error, requestId 01J…" leads you to the exact log lines.

Unsafe incoming ids (spaces, markup, too long) are replaced — otherwise an attacker could inject
fake lines into your logs (**log injection**).

---

## 4. Layers inside a module

The health module is tiny, but it already uses the shape every feature will follow:

```mermaid
flowchart LR
  R["health.routes.ts<br/>URL → handler"] --> C["health.controller.ts<br/>HTTP in/out, status codes"]
  C --> S["health.service.ts<br/>rules, no HTTP"]
  S --> D["pingDatabase()<br/>(repository role)"]
```

| Layer      | Knows about            | Never does                     | Health example                                 |
| ---------- | ---------------------- | ------------------------------ | ---------------------------------------------- |
| Routes     | URLs, middleware order | logic                          | `GET /ready → controller.ready`                |
| Controller | `req`, `res`, status   | SQL, business rules            | ok → 200, degraded → 503                       |
| Service    | business rules         | `req`/`res`, HTTP status codes | DB check with timeout; summarise ok/degraded   |
| Repository | SQL                    | decisions                      | `SELECT 1` (real repositories come in Phase 2) |

**Composition root** — `app.ts` wires them: `createHealthController(createHealthService(deps))`.
Each layer receives what it needs as arguments, so a test can swap any piece.

**Why so strict for a health check?** Because from Phase 4 the same shape holds the inventory
rules. When a CSV importer or a background job needs "receive stock", it calls the _service_ —
the rule exists once, not copied into every HTTP handler.

### Three health endpoints, three audiences

| Endpoint             | Audience                 | Checks DB? | Status codes  | Why                                                        |
| -------------------- | ------------------------ | ---------- | ------------- | ---------------------------------------------------------- |
| `GET /health/live`   | Container runtime        | No         | 200           | "Process alive?" Must never be slow; failing → restart     |
| `GET /health/ready`  | Load balancer / Render   | Yes        | 200 / **503** | "Send traffic here?" 503 → stop routing, but don't restart |
| `GET /api/v1/health` | Humans (web status page) | Yes        | always 200    | The request succeeded; the body says `ok` or `degraded`    |

If liveness checked the DB, a database outage would make the platform restart every API
instance in a loop — making things worse. That distinction is a classic production lesson.

The DB check has a **timeout** (`HEALTH_CHECK_TIMEOUT_MS`): a hung database must not hang the
health check. In **production** the failure reason returned is just `"unavailable"`; the real
driver message (which can contain user names or hosts) is logged server-side only.

---

## 5. Configuration — validated once, typed everywhere

[`config/env.ts`](../../apps/api/src/config/env.ts) declares every variable with Zod:

```ts
PORT: z.coerce.number().int().min(1).max(65535).default(3000),
DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// connection string'),
CORS_ORIGIN: z.string().default('http://localhost:5173').transform(v => v.split(',')...),
```

- Environment variables are always strings; `z.coerce.number()` converts and validates.
- Defaults live in one place, documented.
- The output type `Config` is inferred — the rest of the code gets `config.PORT` as a `number`.
- Nothing else reads `process.env` (one source of truth, easy to audit).
- Outside production, `apps/api/.env` is loaded with Node's built-in `process.loadEnvFile()`
  (no `dotenv` dependency). Real environment variables always win.

**Fail fast** — try starting with no `DATABASE_URL`:

```text
Invalid environment configuration:
  - DATABASE_URL: Invalid input: expected string, received undefined
```

Exit code 1, before opening any port. On Render, the deploy fails visibly instead of running a
broken instance.

---

## 6. Zod — runtime validation that produces types

TypeScript types vanish at runtime (chapter 02). Anything arriving from outside — HTTP bodies,
query strings, env vars, CSV rows, even API responses in the browser — must be checked at
runtime. **Zod** lets you declare a schema once and get both:

```ts
const ReceiveLine = z.object({ sku: z.string().min(1), qty: z.coerce.number().int().positive() });
type ReceiveLine = z.infer<typeof ReceiveLine>; // { sku: string; qty: number }
ReceiveLine.parse(req.body); // throws with per-field issues if invalid
```

Our [`validate()`](../../apps/api/src/middleware/validate.ts) middleware checks `params`,
`query` and `body` together and reports **all** problems in one 400 response:

```json
{
  "status": 400,
  "code": "VALIDATION_FAILED",
  "errors": [
    { "path": "params.id", "message": "Invalid UUID" },
    { "path": "body.qty", "message": "Too small: expected number to be >0" }
  ]
}
```

The parsed values (coerced, defaulted, unknown keys stripped) are available via
`validated(res)`; controllers never trust raw `req.body`.

### The shared package

Schemas the browser also needs live in **`@wms/shared`** (`packages/shared/src`). The same
`HealthResponseSchema` is used by the API tests (contract check) and by the web app (validates
the response before rendering). From Phase 2 the same request schemas validate forms in React
_and_ requests in Express — the two sides cannot drift apart.

**How the import resolves** (an advanced but important detail): `@wms/shared`'s
`package.json` has conditional exports:

```json
"exports": { ".": {
  "development": "./src/index.ts",   // dev, tests, typecheck: use TS source directly
  "types": "./dist/index.d.ts",
  "default": "./dist/index.js"       // production Node: use compiled output
} }
```

`tsx` (`--conditions=development`), Vitest and Vite dev pick the source, so edits are seen
instantly without a build step. The production build (`tsconfig.build.json` clears
`customConditions`) and Node at runtime use `dist/` — `pnpm build` builds `shared` first
because pnpm runs workspace builds in dependency order.

---

## 7. Error handling — one pipeline, one format

### Throw typed errors, never hand-craft responses

[`lib/errors.ts`](../../apps/api/src/lib/errors.ts):

```ts
throw new BusinessRuleError('ASN_INVALID_STATE', { detail: 'ASN-1001 is CLOSED' });
throw new ConflictError('INVENTORY_INSUFFICIENT', {
  detail: '1 available, 2 requested',
  context: { itemId, locationId },
});
```

- `code` — stable, machine-readable; the frontend switches on it.
- `detail` — human-readable, safe to show the user.
- `context` — extra data for **logs only**; never sent to the client.
- `cause` — the original error, kept for the log's stack trace.

### The central error handler

[`middleware/error-handler.ts`](../../apps/api/src/middleware/error-handler.ts) turns anything
thrown into an RFC 9457 problem response:

```mermaid
flowchart TD
  T[something thrown] --> N{normalizeError}
  N -->|AppError| A[use as-is]
  N -->|ZodError| V[ValidationError 400]
  N -->|body-parser| B[400 MALFORMED_JSON / 413]
  N -->|Postgres 23505/23503/23514| P[409 UNIQUE / FK / CHECK]
  N -->|anything else| U[500 INTERNAL_ERROR<br/>generic message]
  A & V & B & P & U --> L{status}
  L -->|< 500| W[log warn: code]
  L -->|>= 500| E[log error: full stack + cause]
  W & E --> R["res.status(n).type('application/problem+json')"]
```

Key properties, each covered by a test in `error-handler.test.ts`:

- **Unexpected errors leak nothing.** `throw new Error('password=hunter2')` → client sees a
  generic 500 and the requestId; the log has everything.
- **Database constraints become 409s**, and constraint names stay internal.
- **Async errors are caught** (Express 5).

---

## 8. Logging — structured, correlated, redacted

[`lib/logger.ts`](../../apps/api/src/lib/logger.ts) uses **pino**, the fastest Node logger.

**Structured** means every line is a JSON object, not free text:

```json
{
  "level": "info",
  "time": "2026-12-27T13:12:24.483Z",
  "service": "wms-api",
  "env": "production",
  "version": "0.1.0",
  "requestId": "01a2b7a1-…",
  "req": { "method": "GET", "url": "/api/v1/health" },
  "res": { "statusCode": 200 },
  "responseTime": 12,
  "msg": "GET /api/v1/health 200"
}
```

Log platforms can then filter `requestId = X` or `level = error AND service = wms-api` across
millions of lines. In development, `pino-pretty` prints the same data in colour.

| Practice                        | Where                                           | Why                                      |
| ------------------------------- | ----------------------------------------------- | ---------------------------------------- |
| Log to stdout only              | `createLogger`                                  | The platform collects/rotates; 12-factor |
| Levels per environment          | `LOG_LEVEL` (debug locally, info in production) | Detail when needed, cost control in prod |
| Request-scoped logger `req.log` | pino-http                                       | Every line carries the `requestId`       |
| Redaction                       | `REDACT_PATHS`                                  | Tokens, cookies, passwords never stored  |
| No headers/bodies in access log | serializers in `http-logger.ts`                 | Bodies can contain personal data         |
| Health probes not logged        | `autoLogging.ignore`                            | Avoid thousands of useless lines         |
| `console.*` banned              | ESLint `no-console`                             | Unstructured, unredacted, unleveled      |

**Technical log ≠ audit log.** Logs are for engineers and expire. The business audit trail
("manager X approved variance −1") is a database table (Phase 2+), queryable and permanent.

---

## 9. Security middleware

[`middleware/security.ts`](../../apps/api/src/middleware/security.ts):

- **helmet** — sets headers such as `X-Content-Type-Options: nosniff`,
  `Strict-Transport-Security`, a strict `Content-Security-Policy`, and removes
  `X-Powered-By: Express` (don't advertise your stack).
- **CORS** — browsers block cross-origin calls unless the server allows the origin. Allow-list
  from `CORS_ORIGIN`. With the same-origin proxy it rarely applies, but it protects direct calls.
- **Rate limiting** — `RATE_LIMIT_PER_MINUTE` per client IP on `/api/v1`, answering 429
  problem+json with `Retry-After`. `TRUST_PROXY` tells Express how many proxies sit in front, so
  it reads the real client IP from `X-Forwarded-For` — and so a client can't spoof it.

---

## 10. Database pool

[`db/pool.ts`](../../apps/api/src/db/pool.ts): opening a Postgres connection costs a TCP + TLS +
authentication handshake. A **pool** keeps up to `DB_POOL_MAX` connections open and lends one
per query. Settings: idle timeout, connection timeout (fail fast if the DB is unreachable),
`statement_timeout` (Postgres kills runaway queries), `application_name` (visible in pgAdmin).
The `pool.on('error')` listener is mandatory: without it, a dropped idle connection would crash
the process.

---

## 11. Lifecycle — starting and stopping safely

[`server.ts`](../../apps/api/src/server.ts):

- **Graceful shutdown** on `SIGTERM` (sent by Render/Docker on redeploy) and `SIGINT` (Ctrl+C):
  stop accepting connections → let in-flight requests finish → close the DB pool → exit 0.
  A safety timer forces exit after `SHUTDOWN_TIMEOUT_MS`. Without this, a redeploy could cut an
  operator's receipt mid-transaction (the DB would roll it back, but the user sees an error).
- **Keep-alive timeouts** longer than the load balancer's, avoiding random 502s.
- **`unhandledRejection` / `uncaughtException`** → log fatal and exit; the platform restarts a
  clean instance rather than leaving the process in an unknown state.
- **Windows note:** Windows has no real SIGTERM for console processes; Ctrl+C (SIGINT) works.
  SIGTERM behaviour is verified in containers (Phase 0b).

---

## 12. Idempotent commands (Phase 4)

A **command** changes state (move stock); a **query** only reads (list stock). Queries can be
retried freely. Commands can't, unless they are made **idempotent**: doing it twice has the same
effect as once. [ADR-0016](../adr/0016-idempotency-keys-for-stock-changes.md) explains why we need
this; here is how the pieces fit.

```mermaid
sequenceDiagram
  participant W as Web (Move dialog)
  participant M as idempotency middleware
  participant S as inventory.service
  participant D as PostgreSQL
  W->>M: POST /inventory/moves  Idempotency-Key: K (made when the dialog opened)
  M->>D: INSERT idempotency_keys (K, hash, in_progress) ON CONFLICT DO NOTHING
  alt we inserted it (first time)
    M->>S: next() with ctx.idempotencyKey = K
    S->>D: BEGIN · postMovement() · UPDATE idempotency_keys SET completed, response · COMMIT
    S-->>W: 201 MovementResult
  else K exists, completed, same hash
    M-->>W: 201 stored body + Idempotent-Replayed: true   (no stock change)
  else K exists, different hash
    M-->>W: 422 IDEMPOTENCY_KEY_REUSED
  else K exists, in_progress
    M-->>W: 409 IDEMPOTENCY_IN_PROGRESS (Retry-After: 2)
  end
```

Design points worth copying elsewhere:

- **Route order** `requirePermission → validate → idempotency → handler`
  ([`inventory.routes.ts`](../../apps/api/src/modules/inventory/inventory.routes.ts)): only
  allowed, valid requests claim a key.
- **Completion inside the business transaction**, via `RequestContext.idempotencyKey` and
  `completeIdempotencyKey(tx, …)` in [`lib/idempotency.ts`](../../apps/api/src/lib/idempotency.ts).
  The middleware can't do it after the response, because the process could crash between COMMIT and
  "remember the response", and the retry would post again.
- **Release on failure**: a `res.on('finish')` hook deletes the claim when the status is ≥ 400.
  Nothing was committed, so the client may retry with the same key.
- **Stale claims**: a claim still `in_progress` after 2 minutes belonged to a process that died
  (its transaction rolled back), so the next request may take it over.
- The web keeps **one key per opened dialog**
  ([`stock-dialogs.tsx`](../../apps/web/src/features/inventory/stock-dialogs.tsx)): pressing
  Confirm again after an error reuses it; opening the dialog again is a new action and gets a new key.

## 13. State machines and `commandTx` (Phase 5)

### 13.1 A state machine is a table of allowed moves

An ASN has a `status`. Letting any code set any status leads to impossible records ("Closed" but
never checked in). So the allowed moves are written down once:

```ts
// packages/shared/src/inbound.ts
export const ASN_TRANSITIONS = {
  OPEN: ['ARRIVED', 'CANCELLED'],
  ARRIVED: ['RECEIVING', 'RECEIVED', 'CLOSED'],
  RECEIVING: ['RECEIVED', 'CLOSED'],
  RECEIVED: ['CLOSED'],
  CLOSED: [],
  CANCELLED: [],
};
```

The service checks every command against it (`assertTransition` in
[`inbound.service.ts`](../../apps/api/src/modules/inbound/inbound.service.ts)) **after locking
the ASN row**, and throws 422 `ASN_INVALID_STATE` with the current status in the message
(a business rule: "this ASN is RECEIVED, it can't be received again". 409 is kept for edit
conflicts such as `STALE_VERSION` and `TASK_NOT_ASSIGNED`). The web
imports the same map to hide buttons that would fail. Two layers, one rule. Tasks use the same
idea (OPEN → IN_PROGRESS → DONE, with release IN_PROGRESS → OPEN).

Why check after the lock? Two managers press Complete at the same moment. Both read RECEIVING.
Without the lock both would create putaway tasks. With `SELECT … FOR UPDATE`, the second waits,
re-reads RECEIVED, and gets a clean 422. A test proves "no double complete".

The database adds a backstop: a CHECK says every ASN past OPEN has a dock, a carrier and an
arrival time, so even a buggy future caller can't produce a "received" ASN that never arrived.

### 13.2 `commandTx`: one transaction for the command and its idempotency key

Phase 4's inventory service had its own helper that opened a transaction and, at the end,
stored the response under the idempotency key. Phase 5 needs the same for five inbound commands
and task completion, so it moved to [`lib/command-tx.ts`](../../apps/api/src/lib/command-tx.ts):

```ts
return commandTx(db, ctx, 201, async (tx) => {
  const asn = await loadAsn(tx, ctx, id, { lock: true }); // 1. lock the header
  assertStatus(asn, ASN_RECEIVABLE); //                         2. check the state
  const movement = await postMovement(tx, ctx, {...}); //       3. post stock
  await insertReceiptLine(tx, {...movementId}); //              4. link the business row
  return getView(tx, id); //                                    5. response (stored with the key)
});
```

If anything throws, everything rolls back, including the key's response, so a retry with the
same key runs again from scratch.

### 13.3 One module calling another

Completing a putaway task (tasks module) must also close the ASN (inbound module). The task
service calls the inbound **repository** functions inside its own transaction, rather than the
inbound **service** (which would open a second transaction). Rule of thumb: services own
transactions; repositories take whatever transaction (`DbExecutor`) they are given, so they
compose.

## 14. Outbound patterns (Phase 6)

### 14.1 Permissions that depend on the record

`/tasks` now serves put-aways and picks. A receiver may work put-aways, a picker picks, a
manager of either side may release anyone's task of that side. The route can't decide this:
it doesn't know the task's type until the task is loaded. So there are two layers:

- **Route** (coarse): `requireAnyPermission(INBOUND_RECEIVE, OUTBOUND_FULFIL)` lets in anyone
  who could work _some_ task ([`require-permission.ts`](../../apps/api/src/middleware/require-permission.ts)).
- **Service** (exact): `WORK_PERMISSION[task.type]` and `MANAGE_PERMISSION[task.type]` in
  [`task.service.ts`](../../apps/api/src/modules/tasks/task.service.ts); `assertMayWork` throws
  403 if the caller lacks the one for this type. `next` only looks at the types the caller may
  work (`workableTypes`).

The same applies to the request body: PICK completion needs scans, PUTAWAY needs a target bin.
The route passes the raw body; the service validates it with `CompletePickSchema` or
`CompletePutawaySchema` and turns Zod issues into the usual 400 with `body.` paths.

### 14.2 One transaction client, one query at a time

`Promise.all([q1, q2])` looks like a free speed-up, but inside a transaction both queries go to
**the same connection**, and a Postgres connection runs one statement at a time. The pg driver
queues them and now prints a deprecation warning (a future version will throw). Phase 6 made
`loadOrder`, `loadAsn` and the task scan lookup run their queries one after another. Outside a
transaction (on the pool) parallel queries are fine: each gets its own connection.

### 14.3 A work queue in one SQL statement

`POST /tasks/next` must hand each picker a different task, even when ten press it at once:

```sql
SELECT … FROM tasks
WHERE org_id = $1 AND status = 'OPEN' AND type = ANY($2)
ORDER BY id            -- UUIDv7: oldest first
LIMIT 1
FOR UPDATE SKIP LOCKED -- rows another transaction holds are skipped, not waited for
```

Without `SKIP LOCKED`, all ten would wait on the same oldest row and nine would then find it
taken. With it, each gets the next free row immediately. First, though, the service returns the
caller's own IN_PROGRESS task if there is one, so "Next task" never gives one person two jobs.

### 14.4 Moving a reservation with the stock

`postMovement()` lines take an optional `allocatedDelta`. A pick line pair is
`{bin −2, allocated −2}` + `{staging +2, allocated +2}`: on-hand and reservation travel
together in one posting, under the same locks, so there is no moment where the staged units
look free. `reserveStock()` is the reservation-only sibling (allocate, cancel), with the same
lock order (ADR-0020).

## 15. Cycle count patterns (Phase 7)

### 15.1 Fields that depend on who asks

The count detail is one endpoint for everyone, but an operator must never see what the system
expects. [`count.service.ts`](../../apps/api/src/modules/counts/count.service.ts) builds the
full view and then, when the caller lacks `counts:approve`, sets `expected`, `variance` and
`recountSuggested` to `null` and `expectedVisible: false`. The shared schema declares those fields
nullable, so the web client handles both shapes. Rule: **hide data on the server**. Hiding it
only in React would still send it to the browser, where any developer tool shows it.

### 15.2 A 403 with its own code

`SELF_APPROVAL` is a permission problem (the user is a manager, but not for _this_ count), so
it is a 403, not a 422. `ForbiddenError` always uses the code `FORBIDDEN`, so the service throws
the base class with a specific code:

```ts
throw new AppError(403, ErrorCode.SELF_APPROVAL, 'Forbidden', {
  detail: `You counted ${bins}, so another manager must approve this count.`,
  context: { bins },
});
```

The client can then show a precise message ("ask another manager") instead of "no permission".
The check runs in `approve` after locking the count: did the caller complete the latest task of
any bin?

### 15.3 One service per aggregate, tasks still own task work

`count.service` owns the count's lifecycle (create, recount, approve, cancel). Counting a bin is
completing a task, so it lives in `task.service.completeCount`, which reuses claim, release,
idempotency and audit. The two share the count repository; neither calls the other's service.
`complete()` dispatches by `task.type`: PUTAWAY → `completePutaway`, PICK → `completePick`,
COUNT → `completeCount`, each validating its own body schema.

### 15.4 Approval in one transaction

`approve` runs in `commandTx` (transaction + Idempotency-Key):

1. lock the count, check version and state (409 / 422);
2. self-approval check (403);
3. lock bins `FOR SHARE`, then all their balances `FOR UPDATE` sorted by (location, item);
4. stale check: on-hand equals every line's snapshot and no new item appeared (422 `COUNT_STALE`);
5. below-reserved check, naming the orders (422 `INSUFFICIENT_STOCK`);
6. one `postMovement()` ADJUSTMENT per bin with a variance;
7. lines APPROVED, count CLOSED, audit `counts.count.approved`.

All or nothing: a stale fourth bin means no bin is adjusted. A double-click replays the stored
response, so stock is corrected once (tested).

## 16. A screen-shaped read endpoint (Phase 8)

The operator home needs four numbers and maybe one task. Three list calls with filters would
work, but each phone would make them every 15 seconds. `GET /tasks/summary` answers the screen's
question in one request:

```sql
SELECT type,
       count(*) FILTER (WHERE status = 'OPEN')                              AS open,
       count(*) FILTER (WHERE status = 'IN_PROGRESS')                       AS in_progress,
       count(*) FILTER (WHERE status = 'IN_PROGRESS' AND assigned_to = $me) AS mine
FROM tasks
WHERE org_id = $org AND status IN ('OPEN','IN_PROGRESS') AND type = ANY($types)
GROUP BY type;
```

`FILTER (WHERE …)` lets one pass over the rows fill several counters. Rules carried over:

- **Only what the caller may work**: `$types` comes from `workableTypes(ctx)`, the same function
  "Next task" uses, so the screen never shows work the user can't take. Viewers get 403 from the
  route guard.
- **Zeros are filled in** by the service, in a fixed order, so the client never guesses.
- **Read, not decide**: no locks, no transaction. The numbers are a hint; `POST /tasks/next`
  (`SKIP LOCKED`) decides who gets which task.
- **Route order**: `/summary` is registered before `/:id`, otherwise Express would try to load a
  task with id "summary" (and fail UUID validation with a 400).

## 17. The dashboard endpoint: sections that follow permissions (Phase 9)

`GET /api/v1/dashboard?warehouseId=` is the same idea as §16, for a whole page
([ADR-0026](../adr/0026-dashboard-live-aggregates-one-snapshot.md)). The module has the usual
three files:

| File                      | Job                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `dashboard.routes.ts`     | `requireAnyPermission(inventory/inbound/outbound/counts:read)`, validate `?warehouseId` |
| `dashboard.service.ts`    | Picks the warehouse, decides the sections, runs them in one read-only snapshot          |
| `dashboard.repository.ts` | Plain SQL, one function per section, every query filtered by `org_id` and warehouse     |

**Sections follow permissions.** A pure function decides what the caller may see:

```ts
visibleSections(perms) → { stock, movements, accuracy, accuracyUnits, inbound, outbound, taskTypes }
```

- stock and movements need `inventory:read`; accuracy `counts:read`; inbound `inbound:read`;
  outbound `outbound:read`.
- Open work shows PUTAWAY only with `inbound:read`, PICK only with `outbound:read`, COUNT only with
  `counts:read`.
- The variance _units_ need `counts:approve`; otherwise they are `null` (the Phase 7 rule, §15.1:
  the field is present, its value depends on who asks).
- A section the caller can't see is **absent** from the response (`stock?` is optional in
  `DashboardSchema`), so a client can't accidentally render a zero that means "not allowed".

All seeded roles have every read permission, so in the demo the only visible role difference is
the variance units (manager sees "1 unit corrected", viewer doesn't). The filtering itself is
covered by a unit test (`visibleSections(['inbound:read'])` → only inbound).

**Choosing the warehouse.** No `warehouseId` → the first active warehouse by code. A
`warehouseId` that isn't one of _this organization's_ warehouses → 404 (never "exists but not
yours": that would tell an attacker it exists). A malformed id → 400 from `validate`. An
organization with no warehouse gets `{ warehouses: [], warehouse: null, today: null }` and no
sections, and the screen explains what to do.

**Injectable clock.** `createDashboardService(db, now)` gets `now` from `AppDeps`. Production
passes `() => new Date()`; tests pass a fixed instant to check time-zone edges (handbook 03 §17.3).

**Freshness.** The response carries `generatedAt` and `Cache-Control: private, max-age=10`
(`private`: a shared proxy must never serve one tenant's numbers to another).

## 18. Hardening patterns (Phase 10)

### 18.1 Transient errors: 503 + Retry-After ([ADR-0029](../adr/0029-transient-errors-and-client-error-reports.md))

Some failures are nobody's fault and pass on their own. `translateTransientError` in
`lib/pg-errors.ts` recognises them before they become a vague 500:

| PostgreSQL / driver                                       | Code                  | Retry-After |
| --------------------------------------------------------- | --------------------- | ----------- |
| `57014` statement timeout (`DB_STATEMENT_TIMEOUT_MS`)     | `DATABASE_TIMEOUT`    | 5 s         |
| `40001` serialization failure, `40P01` deadlock           | `TRANSIENT_CONFLICT`  | 1 s         |
| `08xxx`, `53300`, `57P01–03`, socket errors, pool timeout | `SERVICE_UNAVAILABLE` | 10 s        |

Why a retry is **safe**: the transaction rolled back (nothing half-saved), and the idempotency
middleware releases the key on any non-2xx answer, so the same `Idempotency-Key` can be sent
again (§12). The error handler logs 503 at `warn` (expected under load) and 500 at `error`.

Also new: `22003` numeric value out of range (e.g. a sum above 2.1 billion in an `int` column) →
**422 `NUMBER_OUT_OF_RANGE`** "A quantity or total is too large. Nothing was saved." It was a 500.

### 18.2 Every route declares its guard

A route without `requireAuth` or `requirePermission` is a data leak waiting to happen. Each guard
middleware is now **marked** (`markGuard(fn, 'permission')`), and
`middleware/route-guards.test.ts` walks the whole Express router: every route under `/api/v1`
must run `authenticate` and then a permission guard. The exceptions are two explicit lists: a
**public** list (`GET /health`, `POST /auth/login`, `/auth/refresh`, `/auth/logout`,
`/client-errors`) and **signed-in only** (`GET /auth/me`). The test also fails if a _new_ public
route appears, and a "test of the test" proves the walker really catches a forgotten guard.

### 18.3 The concurrency gate (`lib/concurrency-gate.ts`)

Checking a password with argon2 costs ~50 ms of CPU **on purpose**. Fifty sign-ins at once would
stall every other request on that instance. The gate:

```ts
const gate = createConcurrencyGate({ concurrency: 4, queue: 50, busyDetail: '…' });
await gate.run(() => verifyPassword(hash, password));
```

- at most `PASSWORD_CHECK_CONCURRENCY` (4) checks run at once; up to `PASSWORD_CHECK_QUEUE` (50)
  wait in line;
- when both are full it throws **503 `SERVICE_UNAVAILABLE`** with `Retry-After: 5` instead of
  queueing forever (a fast "busy" beats a slow timeout);
- a finished task hands its slot straight to the next waiter (no gap, no overtaking).

The same gate wraps the fake check run for unknown emails, so timing never tells an attacker
whether an email exists.

### 18.4 Logs never show SQL parameters

When Drizzle fails it attaches the **query and its parameters** to the error. Parameters can be
an email, a note, a token hash. `serializeError` in `lib/logger.ts` keeps pino's standard error
fields but replaces any `params` / `parameters` key with `"[Redacted]"`, at any depth. The SQL
text stays (it has only `$1, $2` placeholders), which is what you need to debug.

### 18.5 Client error reports (`modules/client-errors`)

`POST /api/v1/client-errors` (no login, 20 per minute per IP, body validated with max lengths)
answers 204 and writes one `warn` line `client error: <kind>` with the report in a `clientError`
field (message, first stack lines, path, requestId, release). If a valid access token is sent it
adds the user and organization id; an expired or forged one just makes the report anonymous (a
crash report must never fail because the session expired). Reports are **logged, not stored**: a
flood can't grow a table.

### 18.6 Audit log read API (`modules/audit`)

`GET /api/v1/audit` (`audit:read`: managers and admins) lists the organization's audit events,
newest first, with keyset paging ([ADR-0014](../adr/0014-keyset-pagination.md)) and filters
`action` (a prefix such as `inbound` or a full action), `entityType`, `entityId`, `actorUserId`,
`from`, `to` (exclusive). Each event carries its actor's name and email for display. A failed
sign-in for an unknown email has no organization, so no tenant ever sees it. It is read-only: there is no route that
edits or deletes audit rows.

## At 1,000 clients

| Concern        | Now                            | At scale                                                                 |
| -------------- | ------------------------------ | ------------------------------------------------------------------------ |
| Instances      | 1                              | N stateless instances behind a load balancer (no code change)            |
| Rate limiting  | In-memory per instance, per IP | Redis store shared by all instances; limits **per tenant** and per user  |
| Logs           | stdout → platform console      | Shipped to a log platform (search, retention, alerts)                    |
| Tracing        | requestId                      | OpenTelemetry traces across API → DB → workers                           |
| Health         | live/ready                     | Same — orchestrators rely on exactly this split                          |
| Slow work      | In request                     | Background workers (CSV import, PDFs, reports) — same codebase/image     |
| Dashboards     | Live aggregates per request    | Totals table, per-tenant cache, nightly rollups, read replica (ADR-0026) |
| DB connections | Pool of 10 per instance        | PgBouncer / Neon pooler in transaction mode in front of Postgres         |
| Config         | `.env` / platform env vars     | Secret manager with rotation; per-tenant config in the database          |

The layering is what makes these swaps local: a Redis rate limiter is a change in
`security.ts`; tracing is a change in `logger.ts` and `app.ts`; workers reuse services.

---

### Self-check

1. Why is `/health/live` not allowed to check the database?
2. A service needs to reject "ASN is CLOSED". What does it throw, and what does the client receive?
3. Why does `createApp()` take `pingDatabase` as an argument instead of importing the pool?
4. Where would you add a new sensitive field so it never appears in logs?
5. What happens, step by step, when Render redeploys while a request is in flight?
