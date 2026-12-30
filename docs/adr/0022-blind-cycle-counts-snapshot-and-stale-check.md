# ADR-0022: Blind cycle counts, expected snapshot at submit, stale check instead of freezing, separation of duties

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0005](0005-append-only-inventory-ledger.md),
  [ADR-0017](0017-stock-posting-lock-order-and-double-entry.md),
  [ADR-0019](0019-generic-tasks-and-putaway.md),
  [ADR-0021](0021-order-lifecycle-pick-tasks-and-shipping.md)

## Context

The system's numbers drift from the shelves: miscounts at receiving, picks from the wrong bin,
damage nobody reported. A WMS corrects this with **cycle counts**: count a few bins often,
instead of closing the whole warehouse once a year for a full stock-take. We had to decide:

- what the counter sees,
- when "what the system expected" is measured,
- what happens if stock moves in the bin while a count is under way,
- who may turn a count into a stock correction,
- how a count enters the existing work queue.

## Options considered

1. **What the counter sees:** the expected quantity (faster, people confirm it instead of
   counting) or **nothing: a blind count** (only the bin).
2. **When the expected quantity is measured:** when the count is created, or **when each bin's
   count is submitted** (same transaction as the result).
3. **Movement during a count:** freeze the bins (block every movement until the count is
   approved), or **leave them open and refuse approval if the bin changed (stale check)**.
4. **Approval:** anyone with the permission, or **anyone with the permission except the person
   who counted the bin**.
5. **Work distribution:** a separate count screen, or **COUNT tasks in the existing `tasks`
   table**, so "Next task" hands out counts like putaways and picks.
6. **Correction:** overwrite the balance, or **post an ADJUSTMENT through `postMovement()`** with
   reason `COUNT_VARIANCE`.

## Decision

- **Blind.** A COUNT task names only the bin (`item_id` and `qty` are NULL; CHECK
  `tasks_item_ck`). `GET /counts/:id` returns `expectedQty`, `variance` and `recountSuggested`
  as **null** unless the caller has `counts:approve`. The browser never receives the numbers it
  should not show.
- **Snapshot at submit.** Completing a COUNT task locks the count row, then the task, then the
  balance rows of the bin (FOR UPDATE, global (location, item) order). It reads on-hand of every
  item in the bin plus every scanned item, and writes one `count_lines` row per item:
  `expected_qty` = on hand at that moment, `counted_qty` = what was scanned (0 if not found).
  Because both values come from the same instant, a pick that finished a minute earlier is
  already inside `expected`.
- **Stale check instead of freezing.** At approval the API locks the bins (FOR SHARE) and their
  balances (FOR UPDATE), then compares **on hand** with each line's `expected_qty` and looks for
  items that arrived in the bin since. Any difference → **422 `COUNT_STALE`** naming the bins;
  the manager orders a recount. On hand is compared, not the balance `version`: a reservation
  changes nothing on the shelf and must not invalidate a count.
- **Recount** (`REVIEW → COUNTING`): chosen bins get a new blind COUNT task; their current lines
  become `SUPERSEDED`. Nothing is overwritten: attempt 1 stays visible as history.
- **Separation of duties.** Approving is refused with **403 `SELF_APPROVAL`** if the approver
  completed any bin's latest COUNT task. Managers have `counts:perform` too, so this matters.
- **Approval posts one ADJUSTMENT per bin** with a variance (reason `COUNT_VARIANCE`, reference =
  count number), via `postMovement()`, the only stock write path. Zero-variance lines become
  APPROVED without a movement. A count below the reserved quantity is refused with a message
  naming the orders (422 `INSUFFICIENT_STOCK`).
- **One open count per bin.** Creating a count with a bin that is already in a COUNTING or REVIEW
  count is 422 `BIN_ALREADY_IN_COUNT`. Creation takes a per-organization advisory lock so two
  managers cannot both pass that check at the same moment.
- **Countable bins:** active STORAGE and QUARANTINE bins (where stock is kept and can be wrong).
- **States:** COUNTING → REVIEW (automatically, when the last bin is counted, under the count
  lock) → CLOSED; COUNTING / REVIEW → CANCELLED; REVIEW → COUNTING (recount). Map in
  `@wms/shared` `COUNT_TRANSITIONS`; wrong state → 422 `COUNT_INVALID_STATE`.
- **Recount suggested** (advice only): |variance| ≥ 5, or > 10 % of expected, or anything found
  where nothing was expected. Shared function `recountSuggested()`.

## Consequences

- Good: warehouse work never stops for a count. A busy bin simply needs a recount.
- Good: every correction is an ordinary ledger movement with reason and reference: the ledger
  answers "why did A-01-03 go from 40 to 39?" with "Count variance CC-0001, approved by …".
- Good: one task system, one lock order (header → task → bins → balances), one idempotency
  mechanism across inbound, outbound and counts.
- Trade-off: a bin with constant traffic may go stale repeatedly. Real warehouses count such bins
  at quiet times. Freezing bins (blocking movements) can be added later as an option per count.
- Trade-off: no value thresholds ("variance above ₹10,000 needs a director"), no ABC scheduling,
  no count by item, no automatic count after a short pick. All are additive; deferred.
- At 1,000 clients: the expensive part is the snapshot, which locks only one bin's balance rows
  for a few milliseconds. Counts are per organization and indexed by `(org_id, status, id)`.
