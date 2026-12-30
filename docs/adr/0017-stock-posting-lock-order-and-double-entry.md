# ADR-0017: Stock posting — double-entry movements, fixed lock order, checks before CHECKs

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0005](0005-append-only-inventory-ledger.md) (ledger + balances, single write path)

## Context

ADR-0005 decided _what_ to store: an append-only ledger plus balances, written only by
`inventory.post()`. Phase 4 had to decide _how_ that function behaves when many operators work
at once:

- How is a move represented, so totals always add up?
- How do two transactions touching the same bins avoid both lost updates and deadlocks?
- What stops a bin from being deactivated while stock is being put into it?
- Who explains "not enough stock" to the user: the database or the code?

## Options considered

1. **A move is one row with `from` and `to` columns**, or **two rows (−n, +n) sharing a
   `movement_id`** (double entry).
2. Concurrency: **optimistic version checks** on balances (retry on conflict),
   **SERIALIZABLE isolation** (retry on serialization failure), or **`SELECT … FOR UPDATE`
   on balance rows in a fixed order** (wait, never retry).
3. Negative stock: rely on the **`CHECK (on_hand >= 0)`** constraint alone, or **check in code
   first** and keep the constraint as a backstop.

## Decision

- **Double entry.** Every movement is a list of signed lines, one per bin × item. A MOVE writes
  two ledger rows with the same `movement_id`. SUM(qty_delta) per bin equals its on-hand, and the
  sum over a whole move is 0. Each row also stores `balance_after`, the running balance a person
  reads like a bank statement.
- **Pessimistic row locks in one global order.** `postMovement()`:
  1. locks the bins and items `FOR SHARE` (id order). They can't be deactivated mid-movement,
     because deactivation takes `FOR UPDATE` and then checks for stock;
  2. inserts missing balance rows (`ON CONFLICT DO NOTHING`), then locks all balance rows
     `FOR UPDATE ORDER BY location_id, item_id`.
     Every caller locks in that same order, so two opposite moves (A→B and B→A) queue instead of
     deadlocking. READ COMMITTED isolation is enough, and nothing needs retrying.
- **Check in code, constraint as backstop.** The code computes the new on-hand and returns 422
  `INSUFFICIENT_STOCK` with a sentence the operator can act on ("Only 6 SKU-100 in A-01-02;
  can't remove 7"). It also refuses to go below `allocated`. The CHECK constraints still exist,
  so even a buggy future caller can't store negative or over-allocated stock.
- **Rules enforced for every caller:** stock only in an active **BIN**, active item, one
  warehouse per movement, adjustments must carry a reason (also a DB CHECK).

## Consequences

- Good: proven by tests. 20 parallel adjustments give an unbroken running balance 1…20; two
  racing moves that would overdraw a bin give exactly one 201 and one 422; 10 opposite moves at
  once finish without a deadlock. A reconcile endpoint checks SUM(ledger) = balances.
- Good: one function holds every stock rule. Phases 5–7 only describe their movements.
- Trade-off: hot bins (one dock door receiving everything) serialise their writers. Each
  movement holds its locks for a few milliseconds, so this is far from a bottleneck at demo or
  mid-size scale.
- At 1,000 clients: tenants never contend with each other (locks are per row). Per-tenant hot
  spots are handled by keeping transactions short. Ledger partitioning by month (ADR-0005) and
  incremental reconciliation follow when volume demands it.
