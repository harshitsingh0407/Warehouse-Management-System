# ADR-0020: Allocations are reservations on the balance row; home bin first, then path order

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0005](0005-append-only-inventory-ledger.md),
  [ADR-0017](0017-stock-posting-lock-order-and-double-entry.md)

## Context

A sales order must "hold" stock between the moment we promise it and the moment it leaves the
building. Otherwise two orders can both be promised the same last 5 units, or someone can move
promised units to another bin while the picker walks there. We had to decide:

- Is a reservation a stock movement (ledger rows) or something else?
- Where is "how much is reserved" stored, so every write path respects it?
- Which bins give the stock when there are several?
- What happens to the reservation while goods wait in staging?

## Options considered

1. **Reservation as ledger rows** (move units into a virtual "reserved" bin), **a separate
   reservations table summed on every read**, or **an `allocated` column on the balance row**
   kept in step by the posting code, with an `allocations` table as the detail.
2. **Strategy:** FIFO by receipt date, fewest bins, or **home bin first, then path order**.
3. **Staging:** release the reservation when picked (staged goods become "free"), or **move the
   reservation with the stock** so staged goods stay reserved for their order.

## Decision

- **`inventory_balances.allocated`** is the reserved quantity per bin × item;
  `available = on_hand − allocated`. A CHECK keeps `0 ≤ allocated ≤ on_hand`.
- **`allocations`** rows (ACTIVE → PICKED → SHIPPED, or RELEASED) say _which order_ holds _how
  much_ in _which bin_. They are the detail behind the number and the source for pick tasks.
- **A reservation is not a movement**: no ledger rows. The ledger records goods that moved; a
  promise moved nothing. `reserveStock(tx, ctx, lines)` in `inventory.posting.ts` is the only
  function that changes `allocated` on its own. It locks the balance rows in the **same order as
  `postMovement()`** (sorted location, item, `FOR UPDATE`), re-reads them, checks the bounds
  (422 `INSUFFICIENT_STOCK` otherwise) and writes both columns with `setBalance()`.
- **`postMovement()` gains `allocatedDelta`** per line: a PICK moves on-hand _and_ the
  reservation from the bin to staging in one posting; a SHIP removes both. Every move and
  adjustment checks `on_hand_after ≥ allocated_after`, so reserved units can't be moved or
  written off by accident.
- **Strategy:** candidate bins are active STORAGE bins of the order's warehouse with
  available > 0, read without locks, ordered **home bin first, then `locations.path`, then id**.
  The service takes what each bin can give, then `reserveStock()` re-checks under the lock
  (another order may have won the race in between: that order's allocate fails cleanly instead
  of over-reserving).
- **Partial is allowed**: whatever can be reserved is; the order is PARTIALLY_ALLOCATED and
  "Allocate again" only adds.

## Consequences

- Good: "available" is one column read, no sums, so stock screens stay fast at any size.
- Good: one lock order for every stock write (post and reserve), so allocation, picking, moves
  and receiving can't deadlock each other. A test runs three orders against 5 units at once:
  exactly 5 are reserved in total.
- Good: staged goods stay reserved, so nobody can move them off the lane or sell them twice.
- Trade-off: `allocated` is a derived number kept in step by code, not recomputed. The reconcile
  check (Phase 4) compares on-hand with the ledger; a reservation check (sum of ACTIVE + PICKED
  allocations = `allocated`) is a candidate for the same report.
- Trade-off: home bin + path is simple. FIFO by lot/expiry, or "fewest bins", can replace the
  ordering in `allocationCandidates()` without touching tables or APIs.
- At 1,000 clients: candidate search is one indexed query per order on the tenant's balances;
  large wave allocations move to a background job that calls the same `reserveStock()`.
