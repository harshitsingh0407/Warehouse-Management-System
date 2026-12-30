# ADR-0018: Inbound model — ASN state machine, check-in on the ASN, receipt lines tied to the ledger

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0005](0005-append-only-inventory-ledger.md),
  [ADR-0016](0016-idempotency-keys-for-stock-changes.md),
  [ADR-0017](0017-stock-posting-lock-order-and-double-entry.md)

## Context

Phase 5 turns "a truck arrives" into stock. Before writing tables we had to decide:

- What is the lifecycle of an inbound delivery, and who may move it forward?
- Where do the truck details (carrier, trailer, dock door) live?
- How does a receipt relate to the stock ledger, and how is a wrong scan undone?
- Where do damaged units go?
- What happens when more, fewer or unexpected items arrive?
- How does a receipt stay safe against double-clicks and two operators at once?

## Options considered

1. **Lifecycle:** free-form status column edited by the UI, or an **explicit state machine**
   (allowed transitions defined once, in `@wms/shared`, enforced by the service).
2. **Truck details:** a separate `receipts` header table (one row per truck, many trucks per
   ASN), or **columns on the ASN** (one truck per ASN).
3. **Receipt storage:** receipts change balances directly, receipts are only ledger rows, or
   **a `receipt_lines` table whose every row points at the ledger movement it created**.
4. **Undo:** delete the receipt, edit its quantity, or **void it by posting the opposite
   movement** (keeping both).
5. **Mismatches:** reject over-receipts, or **accept them and flag the line** (OVER / SHORT /
   DAMAGED). Items not on the ASN: accept as an extra line, or **reject with a clear error**.

## Decision

- **State machine.** `OPEN → ARRIVED → RECEIVING → RECEIVED → CLOSED`, plus `OPEN → CANCELLED`.
  ARRIVED/RECEIVING may jump to RECEIVED (complete with putaway) or CLOSED (nothing good arrived).
  `ASN_TRANSITIONS` and `canAsnTransition()` live in `@wms/shared`, so the UI hides buttons with
  the same rule the API enforces. Illegal moves return 422 `ASN_INVALID_STATE` naming the current
  status _(corrected in Phase 6: this ADR first said 409; the code has always returned 422, a
  business rule, not an edit conflict)_. Only OPEN ASNs can be edited or cancelled.
- **Check-in lives on the ASN** (`carrier`, `trailer_no`, `dock_location_id`, `arrived_at`,
  `arrived_by`). A DB CHECK guarantees every ASN past OPEN has them. One truck per ASN is how the
  demo story and most small warehouses work; multiple trucks per ASN is deferred.
- **`receipt_lines` link to the ledger.** Each receipt posts exactly one RECEIPT movement through
  `postMovement()` (reference = ASN number) and stores its `movement_id`. So the receiving screen,
  the discrepancy report and the stock ledger always agree, and the ledger stays the only thing
  that changes balances.
- **Condition decides the bin.** GOOD goes to the ASN's dock bin. DAMAGED goes to the warehouse's
  first active QUARANTINE bin, so damaged units are counted but can never be picked.
- **Void = reverse posting.** Voiding posts an opposite RECEIPT movement and stamps `voided_at`,
  `voided_by`, `void_movement_id` (a CHECK keeps them all-or-nothing). Nothing is deleted.
- **Accept and flag.** Over-receipt is allowed and flagged OVER (the supplier sent extra; the
  dock has it). Short lines are flagged SHORT at completion. An item not on the ASN is refused
  with 422 `ITEM_NOT_ON_ASN`: a stranger item is usually a wrong scan.
- **Concurrency.** Every inbound command locks the ASN row `FOR UPDATE` first, then (inside
  `postMovement`) bins/items/balances. Receipts and the other commands that change stock or
  status (check-in, void, complete, task complete) require an `Idempotency-Key`. Create / edit /
  cancel are protected by the unique ASN number and the `version` check instead.
- **Complete** creates the putaway tasks ([ADR-0019](0019-generic-tasks-and-putaway.md)) in the
  same transaction and sets RECEIVED, or CLOSED if there is no good stock to put away.

## Consequences

- Good: every unit on the dock is explainable from the ASN screen down to a ledger row; audits
  and supplier disputes need no extra report.
- Good: tests prove 10 concurrent receipts on one ASN all land, an idempotent replay posts once,
  and a void returns the bin to zero.
- Trade-off: one truck per ASN. A second truck needs a second ASN until a `receipts` header table
  is added (the change is additive: receipt lines would gain a `receipt_id`).
- Trade-off: the ASN row is a per-ASN lock. Two operators receiving the same ASN queue for a few
  milliseconds each; different ASNs never contend.
- At 1,000 clients: all tables are tenant-scoped with composite `(org_id, …)` foreign keys and
  `(org_id, status, id DESC)` indexes, so each tenant's inbound list stays an index range scan.
