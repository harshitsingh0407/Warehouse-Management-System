# Phase 7 — Cycle counts: blind count, review, approve

- **Date:** 2026-12-28
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16 on port 5435)
- **Commits:** none yet (by decision)

---

## 1. Goal

Demo rows 11–12: the system says a bin holds 40, the shelf holds 39. A warehouse must find and
fix that without stopping work and without letting one person quietly change stock. Concretely:

- a manager creates a **cycle count** (CC-0001) for a few bins; each bin becomes one **COUNT
  task** in the normal work queue;
- the operator counts **blind**: the screen shows the bin, never what the system expects;
- the server records **expected vs counted** at the moment of submission (snapshot under lock);
- when the last bin is counted the count goes to **review**: the manager sees the differences,
  orders a **recount** of doubtful bins, or **approves**;
- approval posts one **ADJUSTMENT** per bin with a difference (reason `COUNT_VARIANCE`, reference
  CC-0001) through `postMovement()`;
- refused when the bin changed since counting (**stale**), when the approver counted it
  themselves (**separation of duties**), or when the count is below stock reserved for orders.

---

## 2. What changed

### `packages/shared`

| File            | Change                                                                                                                                                                                                                                                                                                                                                      |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/counts.ts` | **New.** Count statuses + labels, `COUNT_TRANSITIONS`, `canCountTransition`, line and bin statuses, `recountSuggested()` (≥ 5 units, > 10 %, or found where nothing expected), read models (line with nullable expected / variance, bin, summary, detail with `expectedVisible`), list query, `CreateCount`, `Recount`, `CompleteCount`, `CountedQtySchema` |
| `src/tasks.ts`  | Type COUNT; `itemId`, `sku`, `itemName`, `qty` nullable; `TaskSchema.count`; list filter `countId`                                                                                                                                                                                                                                                          |
| `src/errors.ts` | `COUNT_INVALID_STATE` (422), `COUNT_STALE` (422), `BIN_ALREADY_IN_COUNT` (422), `SELF_APPROVAL` (403)                                                                                                                                                                                                                                                       |
| `src/rbac.ts`   | New `counts:read` (everyone); `counts:perform` (operator+) and `counts:approve` (manager+) already existed                                                                                                                                                                                                                                                  |
| tests           | `counts.test.ts` (state machine, recount rule, command schemas), rbac counts case                                                                                                                                                                                                                                                                           |

### `apps/api` — database

| File                                          | Purpose                                                                                                                                                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/db/schema/counts.ts`                     | **New.** `counts` (number unique per org, status CHECK, "closed ⇒ closed_at + approved_by" CHECK) and `count_lines` (one per task × item, expected and counted ≥ 0, "approved ⇒ approver, and no variance or a movement" CHECK; bin FK incl. warehouse) |
| `src/db/schema/platform.ts`                   | **New table** `org_sequences (org_id, name, value)` for generated numbers (ADR-0023)                                                                                                                                                                    |
| `src/db/schema/tasks.ts`                      | Type COUNT; `count_id` FK; `item_id`, `qty` nullable with `tasks_item_ck` (COUNT ⇔ no item / qty); `tasks_source_ck` COUNT ⇒ count; `tasks_done_ck` no movement needed for COUNT; index `(org_id, count_id)`                                            |
| `drizzle/0007_cycle_counts_and_sequences.sql` | Generated and reviewed                                                                                                                                                                                                                                  |

No seed changes: the demo creates its count live.

### `apps/api` — code

| Path                                      | Purpose                                                                                                                                                                       |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lib/sequences.ts`                        | **New.** `nextSequenceValue()` (one upsert, in the caller's transaction), `formatDocumentNumber('CC', 7)` → `CC-0007`                                                         |
| `modules/counts/count.repository.ts`      | **New.** Count list / view / lock / update, creation advisory lock, bins in open counts, count tasks, lines, items in bins, orders reserving a bin × item                     |
| `modules/counts/count.service.ts`         | **New.** list, get (blind unless `counts:approve`), create, recount, approve (stale check, self-approval, reserved check, ADJUSTMENT per bin), cancel; audit `counts.count.*` |
| `modules/counts/count.routes.ts`          | **New.** `/counts` endpoints (table below)                                                                                                                                    |
| `modules/tasks/task.service.ts`           | COUNT in the permission maps; `completeCount` (snapshot under lock, last bin ⇒ REVIEW); `movingWork()` guard for nullable item / qty; count lock in `lockForCompletion`       |
| `modules/tasks/task.repository.ts`        | LEFT JOIN items (COUNT has none), join counts; `countId` filter; `countUnfinishedTasks` by count                                                                              |
| `modules/tasks/task.routes.ts`            | `counts:read` / `counts:perform` added to the any-of guards                                                                                                                   |
| `modules/outbound/outbound.repository.ts` | `stagedStock` item id typed non-null (PICK tasks always have one)                                                                                                             |
| `app.ts`                                  | Mounts `/counts`                                                                                                                                                              |

Endpoints (all under `/api/v1`, ✱ = `Idempotency-Key` required):

| Method & path                | Permission                                    | Does                                                                           |
| ---------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------ |
| `GET /counts`, `/counts/:id` | `counts:read`                                 | List (status, warehouse, search, cursor) / detail; expected only for approvers |
| `POST /counts`               | `counts:approve`                              | Create (number generated) + one COUNT task per bin → Counting                  |
| `POST /counts/:id/recount` ✱ | `counts:approve`                              | `{version, locationIds}` → new blind tasks, old lines superseded → Counting    |
| `POST /counts/:id/approve` ✱ | `counts:approve`                              | `{version}` → ADJUSTMENT per bin with a difference → Closed                    |
| `POST /counts/:id/cancel` ✱  | `counts:approve`                              | `{version}` → open tasks cancelled → Cancelled                                 |
| `POST /tasks/:id/complete` ✱ | `counts:perform` for COUNT (checked per type) | `{scannedLocationId, lines: [{itemId, countedQty}]}`; empty list = empty bin   |

### `apps/api` — tests (+14)

`modules/counts/count.int.test.ts`: the demo story (blind task via Next task, wrong bin refused,
operator sees no expected values, manager sees −1 and the recount flag, approve → on hand 6,
ledger row CC-0001, audit trail created → counted → review → approved); missing item counted 0
and unexpected item with expected 0 in one movement, empty bin; recount keeps attempt 1 as
SUPERSEDED and approves attempt 2 without a movement; **stale after a putaway into the bin and
after a new item arrives**; a reservation made after counting is _not_ stale; **self-approval
403**; count below reserved stock refused naming SO-5001; one open count per bin, STAGING not
countable, duplicate bin 400, cancel frees the bins; state machine and version conflicts;
idempotent approve replay posts once; **two last bins submitted at once → REVIEW exactly once**;
**three parallel creates get CC-0001..0003**; roles; tenants.

### `apps/web`

| Path                                     | Purpose                                                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `features/counts/api.ts`                 | `useCounts`, `useCount`, `useCreateCount`, `useCountCommand` (recount / approve / cancel with keys)                         |
| `features/counts/counts-page.tsx`        | List with status filter, search, bins counted / total; opens New count prefilled from `?newBin=`                            |
| `features/counts/count-form-dialog.tsx`  | Warehouse + bins scanned one after another as chips; server errors on the right chip                                        |
| `features/counts/count-detail-page.tsx`  | Per bin: expected / counted / difference (approvers), recount flag, tick-to-recount, Approve with summary, earlier attempts |
| `features/counts/count-task-screen.tsx`  | Blind count: scan bin, then scan item + quantity repeatedly (same item adds up), "Confirm: bin is empty", Next task         |
| `features/counts/count-status-badge.tsx` | Count and bin badges                                                                                                        |
| `features/tasks/*`                       | COUNT dispatch, "Count bin A-01-03" rows, "For" link to the count, count filter chip, Next task for counters                |
| `features/inventory/stock-page.tsx`      | **Count** action per STORAGE / QUARANTINE row (approvers)                                                                   |
| `app/router.tsx`, `app/root-layout.tsx`  | Lazy `/counts`, `/counts/:id`; Counts nav; Tasks also for `counts:read`                                                     |

### Docs

ADR [0022](../adr/0022-blind-cycle-counts-snapshot-and-stale-check.md) and
[0023](../adr/0023-org-sequences-generated-numbers.md); handbook
[07 §6](../handbook/07-wms-domain.md#6-cycle-counts-phase-7),
[03 §16](../handbook/03-database.md#16-phase-7-patterns-snapshot-under-lock-counter-table-advisory-lock),
[04 §15](../handbook/04-backend.md#15-cycle-count-patterns-phase-7),
[06 §13](../handbook/06-frontend.md#13-blind-count-and-review-screens-phase-7);
glossary, architecture, demo script rows 11–12, conventions, READMEs, CHANGELOG.

---

## 3. Data flow walkthrough — count a bin, approve

Count (operator):

```mermaid
sequenceDiagram
  participant U as Count screen (React)
  participant T as task.service
  participant D as PostgreSQL
  U->>T: POST /tasks/next {type: COUNT} → oldest OPEN COUNT task (SKIP LOCKED), claimed
  Note over U: shows only "Go to A-01-03"
  U->>T: POST /tasks/:id/complete {scannedLocationId, lines:[SKU-200 × 39]} · Idempotency-Key
  T->>T: counts:perform? body = CompleteCountSchema?
  T->>D: BEGIN · counts FOR UPDATE · tasks FOR UPDATE
  T->>T: scanned bin = task bin? (else 422 WRONG_LOCATION) · items exist and active?
  T->>D: balances of A-01-03 (+ scanned items) FOR UPDATE → on hand SKU-200 = 40
  T->>D: INSERT count_lines (expected 40, counted 39) · task DONE · audit counted
  T->>D: unfinished COUNT tasks = 0 → counts.status REVIEW, review_at · audit review
  T->>D: store response under the key · COMMIT
  T-->>U: 200 Task (DONE) · "A-01-03 counted"
```

Approve (another manager):

```mermaid
sequenceDiagram
  participant U as Count page
  participant S as count.service
  participant P as postMovement
  participant D as PostgreSQL
  U->>S: POST /counts/:id/approve {version} · Idempotency-Key
  S->>D: BEGIN · counts FOR UPDATE · version? REVIEW? (else 409 / 422)
  S->>S: did this user count any bin? → 403 SELF_APPROVAL
  S->>D: bins FOR SHARE · their balances FOR UPDATE (sorted)
  S->>S: on hand = expected for every line? nothing new in the bins? (else 422 COUNT_STALE)
  S->>S: counted ≥ allocated? (else 422 naming the order)
  S->>P: ADJUSTMENT [A-01-03 SKU-200 −1] reason COUNT_VARIANCE, reference CC-0001
  S->>D: lines APPROVED (+ movement id) · counts CLOSED, approved_by · audit approved · COMMIT
  S-->>U: 200 Count (Closed) · "stock corrected"
```

---

## 4. Key concepts introduced

| Concept                                      | Where to read                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Cycle count vs full stock-take               | 07 §6.1                                                                                   |
| Blind count; role-dependent response fields  | 07 §6.2, 04 §15.1, [ADR-0022](../adr/0022-blind-cycle-counts-snapshot-and-stale-check.md) |
| Snapshot under lock                          | 03 §16.1, 07 §6.3                                                                         |
| Stale check instead of freezing              | 07 §6.4, ADR-0022                                                                         |
| Separation of duties (maker / checker)       | 07 §6.5, 04 §15.2                                                                         |
| Per-tenant counter table (gap-free numbers)  | 03 §16.2, [ADR-0023](../adr/0023-org-sequences-generated-numbers.md)                      |
| Transaction-scoped advisory lock             | 03 §16.3                                                                                  |
| Nullable columns guarded by a per-type CHECK | 03 §16.4                                                                                  |

---

## 5. Why this design & how it scales

- **Blind by construction**: the API leaves expected values out for non-approvers, so no screen
  or browser tool can reveal them. Counting what is there instead of confirming a number is the
  whole point of a count.
- **Snapshot at submit, not at creation**: a count created at 9:00 and done at 11:00 would
  otherwise compare 11:00 shelves with 9:00 numbers, and every pick in between would look like a
  loss.
- **Stale check instead of freezing**: the warehouse keeps working. The rare busy bin gets a
  recount; nobody waits for a manager to unfreeze a bin before a pick.
- **Corrections are ledger movements**: same `postMovement()`, same lock order, same reasons
  list. The ledger explains every unit.
- **Counts reuse the task system**: Next task, claim, release, audit and idempotency came for
  free; COUNT was a type value, one column and CHECK branches.
- **Deviation from the plan**: none in behaviour. `SELF_APPROVAL` is thrown as a 403 `AppError`
  with its own code (the `ForbiddenError` class always uses `FORBIDDEN`).
- **At 1,000 clients**: a count locks one bin's balance rows for milliseconds at submit and its
  bins at approval; counts and tasks are tenant-scoped with `(org_id, …)` indexes; the creation
  advisory lock is per organization, so tenants never wait for each other. ABC classes and
  scheduled counts would add a scheduler that calls the same `create()`.

---

## 6. How to run & verify

Start the 5435 server if the laptop was restarted:

```powershell
Start-Process -WindowStyle Hidden -FilePath "C:\Program Files\PostgreSQL\16\bin\pg_ctl.exe" -ArgumentList 'start','-D','C:\Users\singhh14\pgdata','-l','C:\Users\singhh14\pgdata\logfile'
```

```powershell
pnpm db:migrate
```

```powershell
pnpm dev
```

Open http://localhost:5173 (the seeded opening stock is enough: A-01-03 holds 40 × SKU-200):

1. As `manager@…` → **Inventory → Stock** → row A-01-03 → **Count** → New count dialog with
   A-01-03; add `A-01-04` → **Create count** → CC-0001, Counting, 2 bins "to count".
2. Sign in as `operator@…` → **Tasks** → two "Count bin …" rows for CC-0001 → **Next task** →
   big "Go to A-01-03", nothing else.
3. Scan `A-01-03`, scan `SKU-200`, type `39`, Enter → **Confirm count** → "Counted". **Next
   task** → A-01-04: `SKU-200` × `12` → Confirm.
4. Open CC-0001 as the operator: In review, counted quantities only, "Blind count" note.
5. Sign in as `manager@…` → CC-0001: A-01-03 expected 40, counted 39, difference −1; A-01-04
   12 / 12 / 0 → **Approve** → confirm "1 difference(s) … net −1" → Closed.
6. **Inventory → Ledger**: adjustment A-01-03 SKU-200 −1, balance 39, "Count variance CC-0001",
   by the manager.
7. Optional: count a bin as the manager and press Approve → "You counted B-01-01, so another
   manager must approve this count." Tick it → **Recount selected** → attempt 2.

```powershell
pnpm check
```

### Results on 2026-12-28

- `pnpm check` green: format, lint, typecheck; tests shared **28** (+7), web **14**, API **161**
  (+14). `pnpm build` ok: count detail 8.5 kB, counts list 6.5 kB, task page 15.7 kB (now holds
  three screens), each a lazy chunk.
- Migration 0007 applies on a fresh database (integration tests and the throwaway reset).
  Run `pnpm db:migrate` once on `wms_dev` (harmless if already applied).
- Browser (throwaway stack on :3001/:5174 against `wms_test`, secrets deleted afterwards): steps
  1–7 above exactly: Stock "Count" prefilled the dialog; CC-0001 created; operator's Next task
  gave the blind A-01-03 screen; 39 recorded; A-01-04 12 recorded; operator view blind; manager
  saw 40 / 39 / −1 with no recount flag (1 of 40 < 10 %); approve confirm text correct; Closed;
  ledger row as above. CC-0002 on B-01-01 counted by the manager → self-approval toast; recount
  → attempt 2 with "Earlier attempts". The confirm dialogs were answered by a test stub in the
  browser. Console: only 401s around sign-in / sign-out and the intentional 403.
  Stale and reserved-stock refusals were not clicked (covered by integration tests).

---

## 7. Common mistakes & debugging

| Symptom                                  | Cause / fix                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 422 `BIN_ALREADY_IN_COUNT`               | The bin is in a Counting / In review count. Finish or cancel that one first                               |
| 422 `INVALID_LOCATION_TYPE` on create    | Only STORAGE and QUARANTINE bins are counted (not dock, staging)                                          |
| 422 `WRONG_LOCATION` on a count          | Scanned another bin than the task's                                                                       |
| 422 `COUNT_STALE` on approve             | Stock in the bin moved after it was counted (putaway, pick, adjustment, new item). Tick the bin → Recount |
| 403 `SELF_APPROVAL`                      | You counted one of the bins. Another manager (or admin) approves                                          |
| 422 `INSUFFICIENT_STOCK` naming an order | Counted less than is reserved. Deal with that order's reservation (or recount), then approve              |
| 409 `STALE_VERSION`                      | The count changed (a bin finished, someone recounted) since the page loaded. Reload                       |
| Operator sees no expected column         | By design: only `counts:approve` receives expected quantities                                             |
| Count stays Counting                     | A bin is still to count (or its task was given back). See Tasks filtered by the count                     |

---

## 8. Self-check questions

1. Why must the operator not see the expected quantity, and how does the API guarantee it?
2. Why is the expected snapshot taken at submit and not when the count is created?
3. Which rows are locked during the snapshot, in which order, and why that order?
4. Approval compares on hand, not the balance `version`. What would go wrong with `version`?
5. Why is "freezing" bins not used? What is the price of not freezing?
6. Two operators submit the last two bins at the same instant. Why does the count go to REVIEW
   exactly once?
7. Why can't `MAX(number) + 1` generate CC numbers, and why not a PostgreSQL `SEQUENCE`?
8. What does the advisory lock in create protect, and who waits on it?
9. Why does a manager need the self-approval rule even though managers may approve?
10. A recount was approved with no difference. Which rows exist for that bin, and in which states?

---

## 9. What's next

**Phase 8 — `/ops` operator view**: a phone-first screen for floor staff (large touch targets,
"Next task" front and centre for put-away, pick and count tasks), with camera QR scanning as a
stretch goal. The dashboard (stock by warehouse, open work, inventory accuracy from approved
counts) follows in Phase 9.
