# ADR-0021: Order state machine, PICK tasks with scan checks, `SKIP LOCKED` work queue, one shipment per order

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0019](0019-generic-tasks-and-putaway.md),
  [ADR-0020](0020-reservations-and-allocation-strategy.md)

## Context

With reservations in place (ADR-0020) we needed the rest of outbound: the order's states, how
picking is handed to the floor, how we stop wrong picks, how operators get their next job
without fighting over it, and what "shipped" produces. All for a demo, but built so that the
1,000-client version extends it instead of replacing it.

## Options considered

1. **Order states:** a free-form status, or **a shared transition map** like ASNs
   (`ORDER_TRANSITIONS`).
2. **Picking:** pick straight from the order screen, a new `pick_tasks` table, or **the existing
   `tasks` table with type PICK**.
3. **Proof of pick:** trust the operator, scan the bin only, or **scan bin and item**.
4. **Work distribution:** operators choose from a list, or **"Next task" from a queue**, using
   plain `FOR UPDATE` (waits) or **`FOR UPDATE SKIP LOCKED`** (skips rows others hold).
5. **Shipping:** several shipments per order with backorders, or **one shipment per order, short
   lines are not sent later**.
6. **Packing slip:** server-side PDF, or **a print page**.

## Decision

- **States:** OPEN → (PARTIALLY_)ALLOCATED → PICKING → PICKED → SHIPPED, CANCELLED from OPEN /
  ALLOCATED / PARTIALLY_ALLOCATED. The map lives in `@wms/shared`; the API checks it after
  locking the order row and answers **422 `ORDER_INVALID_STATE`**; the UI hides buttons the map
  forbids. Cancel after PICKING is refused (it would need a put-back flow).
- **Release creates one PICK task per allocation** in the shared `tasks` table: from the
  allocation's bin to the warehouse's first STAGING bin (`suggested_location_id`). A CHECK says
  PUTAWAY tasks have an `asn_id`, PICK tasks an `order_id` and `allocation_id`.
- **Scan to confirm:** completing a pick needs `scannedLocationId` and `scannedItemId`; a mismatch
  is 422 `WRONG_LOCATION` / `WRONG_ITEM` with the codes in the message. The body is validated
  per task type inside the task service (the route can't know the type before loading the task).
- **Permissions per task type** in the service: PUTAWAY → `inbound:receive` (manage:
  `inbound:manage`), PICK → `outbound:fulfil` (manage: `outbound:manage`). Routes use
  `requireAnyPermission` as the coarse gate.
- **`POST /tasks/next`:** returns my IN_PROGRESS task if I have one, else locks the oldest OPEN
  task I may work with `FOR UPDATE SKIP LOCKED` and claims it. Pickers pressing at the same
  moment each get a different task, and nobody waits on another's lock.
- **Completing a pick** locks order → task → balances, posts one PICK movement with
  `allocatedDelta` (ADR-0020), sets the allocation PICKED, and, if no unfinished task is left
  under the locked order, sets the order PICKED in the same transaction.
- **Ship** (operator permission: floor work) posts one SHIP movement for everything staged for
  the order, sets allocations SHIPPED, writes one `shipments` row (unique per order: carrier,
  tracking number, movement id) and the order becomes SHIPPED. Idempotency-Key required, as for
  allocate, release, cancel and task completion.
- **Packing slip** = `GET /orders/:id/packing-slip` (a read model built for printing) + a print
  page. "Save as PDF" in the browser covers PDFs.

## Consequences

- Good: inbound and outbound share one task system (list, claim, release, next, audit), one
  lock order and one idempotency mechanism.
- Good: tests prove 4 pickers get 4 different tasks at once, the order turns PICKED exactly on
  the last pick, wrong scans move nothing, and a replayed allocate reserves once.
- Trade-off: one shipment per order and no backorders. Both are additive later: drop the unique
  key and add `shipment_id` to allocations; add backorder lines.
- Trade-off: one staging bin per warehouse (the first by code). Lane assignment per carrier or
  door is a later rule in `findStagingBin()`.
- Trade-off: no short pick. If the bin holds less than the system says, the operator gives the
  task back and a manager investigates; Phase 7 (cycle counts) is where short-pick handling plugs in.
- At 1,000 clients: `SKIP LOCKED` is the standard Postgres work-queue pattern and scales to
  hundreds of concurrent pickers per tenant; the queue query uses the `(org_id, status, id)`
  task index.
