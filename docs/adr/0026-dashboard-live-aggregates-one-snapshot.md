# ADR-0026: Dashboard read model: live aggregates in one snapshot now, rollups later

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0005](0005-append-only-inventory-ledger.md),
  [ADR-0012](0012-rbac-roles-as-permission-bundles.md)

## Context

Managers land on a dashboard: stock on hand, bins used, inventory accuracy, open work per type,
inbound and outbound pipelines, and units moved per day for 14 days. Every number already exists
in our tables (balances, ledger, tasks, ASNs, orders, counts). The questions are **where the
numbers are computed** and **how they stay consistent with each other**.

A dashboard that says "77 units on hand" in one tile and adds up to 76 in another loses the
client's trust in the whole system.

## Options considered

1. **One endpoint per tile**: simple routes, but 6–10 requests per screen, each seeing the
   database at a slightly different moment (a receive landing between two calls makes the tiles
   disagree).
2. **Live aggregates, one screen-shaped endpoint, one snapshot**: `GET /api/v1/dashboard` runs
   every section inside one `REPEATABLE READ, READ ONLY` transaction, so all numbers come from the
   same instant.
3. **Pre-computed rollups now** (a daily summary table filled by a job, or materialized views):
   fastest reads, but needs a background job runner (Phase 10+), rebuild logic when history is
   corrected, and "today" is never live.

## Decision

Option 2 now, with measurement and a written path to option 3.

- **One request, one snapshot.** `db.transaction(fn, { isolationLevel: 'repeatable read',
accessMode: 'read only' })`. PostgreSQL gives every query in it the same snapshot; read-only
  lets it skip some bookkeeping and refuses accidental writes.
- **Plain SQL for reporting queries** through drizzle's `sql` template: `count(*) FILTER (WHERE …)`,
  grouping by the local calendar day, CTEs. Days with no movements are filled with zeros in the
  service (`fillMovementDays`). Reporting SQL is clearer than a query builder.
- **Time zones in SQL.** "Today" and every window start come from the injected clock `now` and
  the warehouse time zone (`AT TIME ZONE`), so a warehouse in Asia/Kolkata gets its own midnight
  regardless of where the server runs. The clock is injectable, so tests pin it.
- **Sections follow permissions.** Each section is computed only when the caller can read its
  source (`inventory:read`, `counts:read`, `inbound:read`, `outbound:read`); the variance units
  need `counts:approve` (null otherwise, as in Phase 7). A user who can read none of them gets 403.
- **Freshness by polling** every 30 s from the browser, plus `Cache-Control: private, max-age=10`
  and invalidation after the user's own work. No server push.
- **Measured, not guessed.** `pnpm db:seed:volume` builds a disposable tenant with 5,000 bins,
  500 items and 200,000 ledger rows and prints timings and `EXPLAIN` plans (see handbook 11 §6).

## Consequences

- Good: every tile agrees with every other; no new infrastructure; numbers are live; the endpoint
  is easy to test with a fixed clock.
- Measured at 200k ledger rows: whole dashboard ~310 ms median; the stock tiles ~230 ms because
  they aggregate every balance row (~192k), movements ~50 ms using `(org_id, created_at)`.
  Fine for a demo and for small tenants; **not** fine for a busy tenant polled by many managers.
- Trade-off: each open dashboard costs one ~300 ms read every 30 s. 100 managers ≈ 1 query/s.
- Scale path, in order: (1) a maintained totals table per warehouse updated in the posting
  transaction, or a covering index for the stock query; (2) a short per-tenant cache (Redis, 10 s)
  so many managers share one computation; (3) a nightly rollup table for days before today, so the
  14-day chart reads 13 rows plus "today live"; (4) a read replica for reporting. The endpoint's
  response shape does not change at any step.
