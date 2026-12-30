# ADR-0013: Optimistic concurrency with a `version` column

- **Status:** Accepted
- **Date:** 2026-12-28

## Context

Two people can open the same record (say item SKU-100) at the same time. Alice changes the
name, Bob changes the home bin, both press Save. Without protection, Bob's save writes the
**old** name he loaded back over Alice's change. This is the "lost update" problem, and nobody
notices it happened.

Master data is edited rarely and briefly, by a few people. Later phases (stock balances, tasks)
have heavier contention, but they use row locks inside one transaction (`SELECT … FOR UPDATE`,
handbook 03 §7). This ADR is about edits that span **two HTTP requests**: read the form, then
save it seconds or minutes later.

## Options considered

1. **Last write wins**: no check. Simple, and silently loses data.
2. **Pessimistic locking / checkout**: "Alice is editing this record". Needs lock expiry,
   breaks when a browser tab is closed, and is overkill for rare edits.
3. **Compare timestamps** (`updated_at`): works, but clocks and millisecond precision make
   equality comparisons fragile across languages and drivers.
4. **Integer `version` column**: starts at 1, goes up by 1 on every real change. The client
   sends back the version it read; a mismatch means someone saved in between.

## Decision

Option 4. Every master-data table has `version int NOT NULL DEFAULT 1`.

- Responses include `version`. A PATCH body **must** include it (`UpdateXSchema`).
- The service reads the row `FOR UPDATE`, compares versions, and on a mismatch returns
  **409 `STALE_VERSION`** with both numbers in the logs. The UI tells the user to reload.
- The UPDATE sets `version = version + 1` in the same statement as the change.
- A PATCH that changes nothing (field-by-field `diff`) does **not** bump the version or write
  an audit row, so saving an unchanged form is harmless.

## Consequences

- Good: no lost updates, no lock bookkeeping, a standard HTTP answer (409) that clients
  understand; the same `version` can later become an HTTP `ETag` / `If-Match` header without
  changing the database.
- Good: CSV imports use the current version of each row they upsert, so they apply the same
  rules as forms.
- Trade-off: clients must keep the version they read. Our web forms do it automatically; API
  integrators must be told (documented in the API contract).
- At 1,000 clients: unchanged. Optimistic checks cost nothing when there is no conflict, and
  conflicts on master data stay rare however many tenants there are.
