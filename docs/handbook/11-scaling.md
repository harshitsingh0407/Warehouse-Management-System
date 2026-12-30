# 11 — Scaling from 1 to 1,000 clients

> Goal: understand what "scale" really means for a multi-tenant WMS, which parts of our design
> already prepare for it, and the concrete steps — in order — we would take as clients grow.
> Revisited with measurements in Phase 10 (hardening / load test).

---

## 1. What actually grows

"1,000 clients" is not one number. Each dimension stresses a different part of the system:

| Dimension        | Example at 1–2 clients | Example at 1,000 clients                 | Stresses                                 |
| ---------------- | ---------------------- | ---------------------------------------- | ---------------------------------------- |
| Tenants          | 2 orgs                 | 1,000 orgs                               | Isolation, onboarding, per-tenant config |
| Concurrent users | 5                      | 5,000–20,000 (shift peaks)               | API instances, DB connections            |
| Write rate       | a few movements/min    | 100s of ledger rows/sec                  | DB locks, write throughput               |
| Data volume      | thousands of rows      | 100s of millions of ledger rows          | Indexes, query plans, storage, backups   |
| Reporting        | occasional             | heavy dashboards & exports               | Read load competing with operators       |
| Enterprise needs | none                   | SSO, audit exports, SLAs, data residency | Features + operations                    |

The good news: a well-built Postgres + stateless API handles the first several hundred
small/medium tenants on modest hardware. Most scaling work is **removing the first bottleneck
you measure**, not rewriting.

---

## 2. Foundations already in our design (Phase 0–2)

These cost almost nothing now and are very expensive to retrofit:

| Decision                                                     | Why it matters at scale                                                                                         |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **Stateless API** (JWT access tokens, no in-memory sessions) | Any request can go to any instance → add instances behind a load balancer                                       |
| **`org_id` on every table + every query**                    | Clean path to Row-Level Security and to moving big tenants out                                                  |
| **UUIDv7 IDs generated in the app**                          | No central sequence bottleneck; IDs are time-ordered (good index locality); safe to merge data across databases |
| **Append-only ledger + balances**                            | Reads hit small balances table; ledger can be partitioned/archived                                              |
| **Single write path `inventory.post()`**                     | One place to optimise, instrument, or move behind a queue                                                       |
| **Modular monolith boundaries**                              | A hot module can be extracted without untangling spaghetti                                                      |
| **Idempotency keys**                                         | Retries (inevitable with load balancers and flaky Wi-Fi) are safe                                               |
| **Structured logs with requestId/orgId/userId**              | Filter one tenant's problem among millions of log lines                                                         |
| **Migrations in Git, additive changes**                      | Zero-downtime deploys while clients are working                                                                 |
| **API versioning `/api/v1`**                                 | Integrations by clients don't break as we evolve                                                                |
| **Config from environment**                                  | Same image runs in any region/tier                                                                              |

---

## 3. The scaling path, step by step

Do these **in order, only when measurements say so**. Premature scaling adds cost and
complexity with no benefit.

### Step 1 — Measure (always first)

- Add metrics: request rate, latency (p50/p95/p99), error rate per endpoint and per tenant; DB
  connections, slow queries (`pg_stat_statements`), lock waits.
- **OpenTelemetry** tracing: one trace shows a request across API → DB, with timings per span.
- Set SLOs (e.g. "95% of scans confirm in < 300 ms") and alert on them.

### Step 2 — Vertical + query tuning

- Bigger DB instance (CPU/RAM) — the cheapest, fastest win.
- Indexes matched to real queries: every tenant table gets composite indexes **starting with
  `org_id`** (e.g. `(org_id, location_id, item_id)` on balances).
- Cursor pagination (not `OFFSET`) for long lists — already our convention.

### Step 3 — Connection pooling

Each Postgres connection is a process using several MB of RAM; Postgres handles hundreds, not
tens of thousands. With 20 API instances × 20 connections you already hit 400.
→ Put **PgBouncer** (or Neon's built-in pooler) in **transaction mode** between API and DB.
Thousands of client connections share a few dozen real ones.
_Our code impact:_ keep transactions short; avoid session-level state (`SET` outside a
transaction). Our `withTx` pattern already does this.

### Step 4 — Horizontal API scaling

- Run N identical API containers behind a load balancer; autoscale on CPU/latency.
- Rate limiting must then be **shared** (Redis store for express-rate-limit) and **per tenant**,
  so one noisy client cannot starve others.
- _Our code impact:_ configuration only, because the API is stateless.

### Step 5 — Background jobs

Move slow or bursty work off the request path into a **job queue** (e.g. pg-boss on Postgres, or
BullMQ on Redis) processed by separate **worker** containers:

- CSV imports, PDF packing slips, label sheets, reports and exports, emails/webhooks,
  nightly ledger-vs-balance reconciliation.
- Use the **transactional outbox** pattern: write "job requested" in the same DB transaction as
  the business change, so a job is never lost or sent for a rolled-back change.

### Step 6 — Caching

- Cache **read-mostly** data: item master, location tree, permissions per role (in-process LRU,
  then Redis). Invalidate on write.
- **Never cache stock balances for decisions** (allocation, picking) — those must read the
  locked database row. Dashboards may use slightly stale aggregates.
- HTTP caching/CDN for static frontend assets (already the case with Netlify).

### Step 7 — Read replicas

Reports and dashboards run heavy aggregate queries. Route them to a **read replica** (async
copy of the primary). Operators' transactional work stays on the primary.
_Our code impact:_ the repository layer gets a `readOnly` connection option; services choose it
for reporting endpoints.

### Step 8 — Data lifecycle: partitioning & archiving

- **Partition `inventory_transactions` by month** (Postgres declarative partitioning). Queries
  on recent data touch small partitions; old partitions are detached and archived to cheap
  storage.
- Same for `audit_log`.
- Retention policy per tenant contract.

### Step 9 — Tenant isolation hardening

| Model                          | Isolation                                            | Cost / ops                     | When                           |
| ------------------------------ | ---------------------------------------------------- | ------------------------------ | ------------------------------ |
| Shared schema + `org_id` (now) | App-enforced                                         | Lowest                         | Default                        |
| **+ Row-Level Security**       | DB-enforced — even a buggy query can't cross tenants | Low                            | Before onboarding many tenants |
| Schema per tenant              | Strong                                               | Migrations × N; pooling harder | Rarely worth it                |
| Database per tenant            | Strongest, per-tenant backup/restore, data residency | Highest                        | Large/regulated clients only   |

The realistic end state is **hybrid**: most tenants on shared, RLS-protected databases; a few
enterprise tenants on dedicated databases (or regions). A small **tenant directory** maps
`org_id → database`, and the connection layer picks the right pool. Because every query already
carries `org_id`, application code barely changes.

**How RLS works (preview):** each transaction runs `SET LOCAL app.org_id = '…'`; a policy
`USING (org_id = current_setting('app.org_id')::uuid)` makes Postgres itself hide other tenants'
rows. Our repository filter stays as defence in depth.

### Step 10 — Enterprise features & operations

- **SSO** (OIDC/SAML) and SCIM user provisioning — big clients require it.
- Per-tenant configuration and feature flags (enable lots, LPNs, wave picking per client).
- Audit-log export, data export/deletion on request (GDPR-style obligations).
- Backups with tested restores (point-in-time recovery), defined RPO/RTO.
- Multi-region only if latency or data residency demands it.
- Security: dependency scanning, SAST, penetration tests, SOC 2 controls.

### Step 11 — Only then: extract services

If one module has radically different scaling or release needs (e.g. reporting/analytics,
or a carrier-integration hub), extract it behind its existing service interface and communicate
via events. Most companies at "1,000 clients" are still a monolith plus workers.

---

## 4. Rough capacity & cost stages (order of magnitude)

| Stage      | Tenants | Typical setup                                                                     | Indicative monthly cost |
| ---------- | ------- | --------------------------------------------------------------------------------- | ----------------------- |
| Demo (now) | 1–2     | Netlify free, Render free (sleeps), Neon free                                     | $0                      |
| Pilot      | 5–20    | Always-on API instance, Neon paid tier, error tracking                            | ~$50–150                |
| Growth     | 50–200  | 2–4 API instances, pooler, workers, managed Redis, log platform                   | ~$500–2,000             |
| Scale      | 1,000   | Autoscaled API, primary + replicas, partitioned ledger, RLS, SSO, 24×7 monitoring | ~$5,000–20,000+         |

Costs depend heavily on usage and provider; the point is that each stage is an **incremental
infrastructure step on the same codebase**.

---

## 5. Where each change lands in our code

| Change                               | File / layer (from Phase 1 onward)                             |
| ------------------------------------ | -------------------------------------------------------------- |
| Pooling, replicas, tenant DB routing | `apps/api/src/db/` connection factory                          |
| RLS                                  | A migration + `withTx` sets `app.org_id`                       |
| Shared/per-tenant rate limits        | `apps/api/src/middleware/rate-limit.ts`                        |
| Background jobs / outbox             | New `apps/api/src/jobs/` + `worker.ts` entry point, same image |
| Caching                              | Service layer of `masterdata`, `auth` (permissions)            |
| Partitioning                         | Migration on `inventory_transactions`, `audit_log`             |
| Tracing/metrics                      | `apps/api/src/lib/telemetry.ts`, logger config                 |
| SSO                                  | `modules/auth` (new login strategy; token layer unchanged)     |
| Dashboard rollups / totals table     | `modules/dashboard` repository; posting code for totals        |

---

## 6. Measured: the dashboard at 200,000 movements

Step 1 says "measure first", so Phase 9 added a measuring tool:

```powershell
pnpm db:seed:volume
```

It refuses to run in production or on a database whose name doesn't end in `_dev`, `_test` or
`_local`, and it creates a separate organization (`VOLUME`) so the demo data is untouched: 5,000
bins, 500 items, 200,000 ledger rows over 90 days (~21 s). Then it times the dashboard. Results on
the company laptop (PostgreSQL 16, local):

| Part of `GET /dashboard`          | Time        | Why                                                        |
| --------------------------------- | ----------- | ---------------------------------------------------------- |
| **Whole dashboard** (5 runs)      | ~310 ms med | One read-only snapshot, six sections                       |
| Stock tiles (on hand, SKUs, bins) | ~230 ms     | Sums all ~192,000 balance rows: work grows with the data   |
| Movements per day (14 days)       | ~50 ms      | `(org_id, created_at)` index reads only 30,588 recent rows |
| Accuracy, work, inbound, outbound | 1–4 ms each | Small tables or narrow indexed filters                     |

What this means at each stage:

- **Demo / pilot** (tens of thousands of rows): well under 100 ms. Nothing to do.
- **One busy tenant** (millions of balance rows, 50 managers with the dashboard open, polling
  every 30 s): ~2 heavy queries per second for one tenant. Time for the first step below.
- **1,000 tenants**: most are small, a few are huge. Do the steps in order and measure after each.

The path, cheapest first (the response shape never changes, so the screen doesn't either):

1. **Totals table**: `warehouse_stock_totals (org_id, warehouse_id, units_on_hand, …)` updated
   by `postMovement` in the same transaction as the balance change. The stock tiles become one
   row read. Cost: one more row lock per movement (a hot row for very busy warehouses, which can
   be split into a few buckets and summed).
2. **Per-tenant cache** (Redis, ~10 s TTL, key `dashboard:{org}:{warehouse}`): 50 managers share
   one computation. Our `Cache-Control: private, max-age=10` already allows this freshness.
3. **Daily rollups**: a nightly job writes one row per day and type; the chart reads 13 stored
   days plus "today" live. Needs the background-job runner (Step 5).
4. **Read replica** (Step 7): reporting reads move off the primary.

## 7. Measured: load and concurrency (Phase 10)

`scripts/load-test.mjs` (plain Node, no dependencies) runs four scenarios against a running API
on a **disposable** database. It refuses non-localhost targets unless told otherwise, because it
changes stock and trips the sign-in limiter.

```powershell
$env:LOAD_PASSWORD = "<seed password of the disposable database>"
pnpm load-test -- --duration 30
```

For a capacity run, start the API with `RATE_LIMIT_PER_MINUTE` and `USER_RATE_LIMIT_PER_MINUTE`
raised, otherwise you measure the rate limiter. Login limits stay at their defaults.

Results on 2026-12-28 (company laptop, one API process in **dev mode** (`tsx`, logging every
request), PostgreSQL 16 local, demo data):

| Scenario                                                                          | Result                                                                       |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **read**: 50 users, no pause, balances / ledger / ASNs / orders / dashboard, 30 s | 13,058 requests, **434 req/s**, p50 104 ms, p95 205 ms, p99 255 ms, 0 errors |
| **write**: 20 users moving stock between two bins, 30 s                           | 3,682 moves, **122/s**, p50 160 ms, p95 208 ms, 0 errors; ledger = balances  |
| **race**: 30 people take the **last 5 units** at the same instant                 | exactly **5 succeed**, 25 get `422 INSUFFICIENT_STOCK`; ledger = balances    |
| **login**: 60 failed sign-ins at once from one IP                                 | 30 × 401, then 30 × 429; no 500s                                             |

What it shows:

- **Correctness under contention holds**: row locks in a fixed order (ADR-0017) mean no lost
  updates and no overselling, even with 30 simultaneous takers.
- **One small instance already covers a pilot**: a warehouse of 20 scanners sends a few requests
  per second; we sustained over 400.
- Latency here is mostly **queueing** (50 users, pool of 10 connections, one Node process). A
  production build (`node dist`), `LOG_LEVEL=warn`, more instances and PgBouncer each cut it.
- The password gate's 503 did not appear because the per-IP limit stopped the burst at 30, below
  the gate's 54 slots. The gate is covered by its unit test.

Scale notes from Phase 10:

- **`::int` sums overflow at 2.1 billion.** Dashboard and reconcile sums are cast to `int` today;
  a huge tenant (or years of ledger) needs `bigint` + strings in JSON. Until then the 22003 → 422
  mapping turns an overflow into a clear message instead of a 500.
- **Rate-limit counters are per instance** (memory). With N instances move them to Redis or the
  gateway (ADR-0028).
- **Run this script in CI against staging** after each deploy and track p95 over time. A
  regression shows up as a trend long before a client notices.

---

### Self-check

1. Why is "make the API stateless" a prerequisite for horizontal scaling?
2. Why should allocation never read stock from a cache?
3. What problem does PgBouncer solve, and what coding habit does transaction mode require?
4. When would you move one client to its own database, and what in our design makes that cheap?
5. Why partition the ledger by time rather than by tenant?
6. Why is the stock tile slow at 200,000 rows even though it uses an index, and why does a totals
   table fix it when no index can?
