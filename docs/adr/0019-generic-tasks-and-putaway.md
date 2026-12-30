# ADR-0019: One generic `tasks` table; claim/release; suggested bin with an override reason

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0017](0017-stock-posting-lock-order-and-double-entry.md),
  [ADR-0018](0018-inbound-asn-receipts-model.md)

## Context

After receiving, stock sits on the dock and someone must move it to a storage bin. Phase 6 will
need the same thing for picking. We had to decide:

- One table per kind of work (`putaway_tasks`, `pick_tasks`) or one `tasks` table?
- How do two operators avoid doing the same task?
- How does the system say _where_ to put stock, and what if the operator can't use that bin?
- When is the inbound delivery finished?

## Options considered

1. **Storage:** a table per task type, or **one `tasks` table with a `type` column** and a
   nullable source reference (`asn_id` now, order ids later).
2. **Ownership:** anyone may complete any task, or **claim before working** (OPEN → IN_PROGRESS
   with `assigned_to`), with release back to OPEN.
3. **Suggestion:** no suggestion, a full slotting engine, or **the item's home bin** when it is a
   usable STORAGE bin in the same warehouse, else no suggestion.
4. **Override:** silently accept any bin, forbid other bins, or **accept another bin only with a
   reason** (BIN_FULL, BIN_DAMAGED, BIN_BLOCKED, OTHER + note), audited.

## Decision

- **One `tasks` table**, `type IN ('PUTAWAY')` for now, with from/to locations as composite
  `(org_id, warehouse_id, location_id)` foreign keys (a task can't span warehouses). One
  "My tasks" screen, one claim/release API and one set of indexes serve every task type.
- **Claim / release.** Claim: OPEN → IN_PROGRESS for the caller. Claiming your own task again
  succeeds (double-tap safe); someone else's returns 409 `TASK_NOT_ASSIGNED`. Release: by the
  assignee, or anyone with `inbound:manage` (a supervisor freeing a task left by someone who went
  home). Completing an OPEN task claims it in the same step.
- **Suggested bin = home bin**, checked at task creation. The target on completion must be an
  active STORAGE bin in the task's warehouse (422 `INVALID_LOCATION_TYPE` otherwise). A target
  that differs from the suggestion requires `overrideReason` (400 `OVERRIDE_REASON_REQUIRED`)
  and writes a `task.putaway.overridden` audit event.
- **Completion posts a MOVE** (dock → bin) through `postMovement()` with the ASN number as the
  reference. Lock order: **ASN → task → postMovement**, the same order every inbound command
  uses, so completing tasks and receiving never deadlock.
- **Last task closes the ASN** in the same transaction: after marking the task DONE, the service
  counts unfinished tasks under the locked ASN row; zero → CLOSED + `inbound.asn.closed`.
- Whole-quantity putaway only (one task = one move). Partial putaway is deferred.

## Consequences

- Good: tests prove two operators finishing the last two tasks at the same moment close the ASN
  exactly once, a second operator can't steal a claimed task, and an override without a reason is
  refused.
- Good: Phase 6 picking adds a type value and a source column, not a new subsystem.
- Trade-off: a generic table has nullable columns that only some types use; CHECK constraints per
  type keep it honest.
- Trade-off: "home bin" is a simple rule. A capacity-aware slotting engine can replace the
  suggestion function later without changing the table or the API.
- At 1,000 clients: the task list is indexed `(org_id, status, id DESC)`; operators only ever see
  their own tenant's OPEN/IN_PROGRESS work, which stays small no matter how many tenants exist.
