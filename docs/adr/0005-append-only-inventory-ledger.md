# ADR-0005: Append-only inventory ledger with a single write path

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

"How many drills are in bin A-01-02, and why?" must always have a provable answer. If features
update a `quantity` column directly, history is lost and bugs silently corrupt stock.

## Options considered

1. **Mutable quantity per item × location** — simple, no history.
2. **Ledger only, compute stock by summing** — perfect history, but summing millions of rows on
   every screen is slow.
3. **Append-only ledger + maintained balances table** — like double-entry bookkeeping: every
   movement is an immutable row; a balances table holds the running total, updated in the same
   transaction.

## Decision

Option 3. `inventory_transactions` is append-only (trigger + no UPDATE/DELETE grant).
`inventory_balances` holds `on_hand` and `allocated` per (item, location, lot). **Only**
`inventory.post()` writes to either table; every feature calls it.

## Consequences

- Good: complete audit trail; stock at any past time can be reconstructed; a nightly reconcile
  check (`SUM(ledger) = balances`) detects bugs; one function to test and secure.
- Corrections are compensating `ADJUSTMENT` rows with a reason, never edits.
- At 1,000 clients: the ledger grows fastest of all tables → partition by month, archive old
  partitions, keep balances hot.
