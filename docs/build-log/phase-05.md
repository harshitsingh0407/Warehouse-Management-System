# Phase 5 — Inbound: ASN, check-in, receiving, putaway

- **Date:** 2026-12-28
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16 on port 5435)
- **Commits:** none yet (by decision)

---

## 1. Goal

Turn "a truck arrives with 10 drills" into stock in the right bins, with every step traceable.
This is demo rows 1–7: the first half of the client story. Concretely:

- **ASNs** (what the supplier announced) with lines, edit and cancel while Open;
- **check-in** of the truck (carrier, trailer, dock door);
- **receiving** good and damaged quantities: good → dock bin, damaged → QUARANTINE, each one a
  RECEIPT movement through `postMovement()`; **void** by reverse posting;
- **discrepancy report** (short / over / damaged) and **complete receiving**;
- **putaway tasks**: suggested home bin, claim/release, override with reason, MOVE dock → bin,
  ASN closes itself when the last task is done;
- all safe against double taps, retries and two people working at once.

---

## 2. What changed

### `packages/shared`

| File             | Change                                                                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/inbound.ts` | **New.** ASN statuses + labels, `ASN_TRANSITIONS`, `canAsnTransition`, `ASN_RECEIVABLE`, conditions, ASN / line / receipt read models, list query, Create/Update/CheckIn/Receive commands, discrepancy report + `discrepancyFlags()` |
| `src/tasks.ts`   | **New.** Task types/statuses, override reasons + labels, `TaskSchema`, list query (type, status, asnId, mine), `CompletePutawaySchema` (OTHER needs a note)                                                                          |
| `src/errors.ts`  | `ASN_INVALID_STATE`, `ITEM_NOT_ON_ASN`, `TASK_INVALID_STATE`, `TASK_NOT_ASSIGNED`, `OVERRIDE_REASON_REQUIRED`, `INVALID_LOCATION_TYPE`                                                                                               |
| `src/rbac.ts`    | `inbound:read` (everyone), `inbound:manage` (manager+); `inbound:receive` already existed (operator+)                                                                                                                                |
| tests            | `inbound.test.ts` (state machine, flags, duplicate-line path, OTHER rule), rbac test                                                                                                                                                 |

### `apps/api` — database

| File                                            | Purpose                                                                                                                                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/db/schema/inbound.ts`                      | `asns` (number unique per org, check-in columns, CHECK "past OPEN ⇒ checked in", dock FK incl. warehouse), `asn_lines` (one per item), `receipt_lines` (movement_id, void columns) |
| `src/db/schema/tasks.ts`                        | `tasks` (type, status, asn, from/suggested/to bins as warehouse-scoped FKs, assignee, override reason, CHECKs)                                                                     |
| `drizzle/0005_inbound_asns_receipts_tasks.sql`  | Generated                                                                                                                                                                          |
| `seed-data/asns.csv`, `src/db/seed/asn-seed.ts` | ASN-1001 (ACME-TOOLS, MAIN, 10 × SKU-100), created through the service; skipped if it exists                                                                                       |

### `apps/api` — code

| Path                                    | Purpose                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `modules/inbound/inbound.repository.ts` | ASN list (totals as sub-selects), views, lock, lines, receipt lines, quarantine bin, good stock to put away, task counts |
| `modules/inbound/inbound.service.ts`    | list, get, create, update, cancel, checkIn, receive, voidReceipt, complete, discrepancies                                |
| `modules/inbound/inbound.routes.ts`     | `/asns` endpoints (table below)                                                                                          |
| `modules/tasks/task.repository.ts`      | insert, lock, update, count unfinished, list/detail views                                                                |
| `modules/tasks/task.service.ts`         | list, get, claim, release, completePutaway (closes the ASN on the last task)                                             |
| `modules/tasks/task.routes.ts`          | `/tasks` endpoints                                                                                                       |
| `lib/command-tx.ts`                     | **New.** `commandTx()` = `withTx` + idempotency completion; inventory now uses it too                                    |
| `lib/params.ts`                         | **New.** `IdParamsSchema` (moved from masterdata), `VersionBodySchema`                                                   |
| `lib/keyset.ts`                         | `encodeIdCursor` / `decodeIdCursor` / `toIdPage` for newest-first lists by id                                            |
| `middleware/idempotency.ts`             | Message: key needed "with every stock or workflow change"                                                                |
| `app.ts`                                | Mounts `/asns` and `/tasks` behind `authenticate`                                                                        |

Endpoints (all under `/api/v1`, ✱ = `Idempotency-Key` required):

| Method & path                         | Permission        | Does                                                |
| ------------------------------------- | ----------------- | --------------------------------------------------- |
| `GET /asns`, `GET /asns/:id`          | `inbound:read`    | List (status, supplier, search, cursor) / detail    |
| `POST /asns`, `PATCH /asns/:id`       | `inbound:manage`  | Create / edit while Open (`version`)                |
| `POST /asns/:id/cancel`               | `inbound:manage`  | Open → Cancelled                                    |
| `POST /asns/:id/check-in` ✱           | `inbound:receive` | Open → Arrived                                      |
| `POST /asns/:id/receipts` ✱           | `inbound:receive` | One receipt line + RECEIPT movement                 |
| `POST /asns/:id/receipts/:rid/void` ✱ | `inbound:receive` | Reverse posting, line marked voided                 |
| `GET /asns/:id/discrepancies`         | `inbound:read`    | Expected vs good/damaged, flags, variance           |
| `POST /asns/:id/complete` ✱           | `inbound:receive` | Creates putaway tasks → Received (or Closed)        |
| `GET /tasks`, `GET /tasks/:id`        | `inbound:read`    | Queue (type, status, asnId, mine) / detail          |
| `POST /tasks/:id/claim`, `/release`   | `inbound:receive` | Take / give back (release others: `inbound:manage`) |
| `POST /tasks/:id/complete` ✱          | `inbound:receive` | MOVE dock → bin; reason if not the suggested bin    |

### `apps/api` — tests (+19)

`modules/inbound/inbound.int.test.ts` (18): the whole demo story, role matrix, tenant isolation,
create validation (duplicate item path `body.lines.1.itemId`), edit + cancel rules, check-in
rules (dock must be a DOCK bin of the same warehouse), receive before check-in / item not on ASN,
over and short flags, idempotent replay, **10 concurrent receipts**, void, close when nothing
good arrived + no double complete, override reason + audit, no home bin, claim/release, close
only on the last task, **two last tasks in parallel close exactly once**, list paging and
filters. `db/seed/seed.int.test.ts` (+1): ASN-1001 once, not on re-run.

### `apps/web`

| Path                                            | Purpose                                                                                  |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `features/inbound/api.ts`                       | `useAsns`, `useAsn`, `useDiscrepancies`, `useSaveAsn`, `useAsnCommand` (with keys)       |
| `features/inbound/asns-page.tsx`                | List with status filter, search, received / expected, paging                             |
| `features/inbound/asn-form-dialog.tsx`          | New / edit ASN with line editor; server field errors under the right line                |
| `features/inbound/asn-detail-page.tsx`          | Timeline, lines, receipts (two-step Void), Complete dialog with preview, report, Print   |
| `features/inbound/check-in-dialog.tsx`          | Carrier, trailer, dock picker                                                            |
| `features/inbound/receive-panel.tsx`            | Scan/type item, qty, Good/Damaged; new key after each success                            |
| `features/inbound/asn-status-badge.tsx`         | Coloured status                                                                          |
| `features/tasks/{api,tasks-page,task-page}.tsx` | Queue (To do / My tasks / Done), putaway screen with big "Go to" bin and override reason |
| `features/inventory/record-picker.tsx`          | Also picks partners (supplier field)                                                     |
| `app/router.tsx`, `app/root-layout.tsx`         | Lazy `/inbound`, `/inbound/:id`, `/tasks`, `/tasks/:id`; nav links (`inbound:read`)      |

### Docs

ADR [0018](../adr/0018-inbound-asn-receipts-model.md) and
[0019](../adr/0019-generic-tasks-and-putaway.md); handbook
[07 §4](../handbook/07-wms-domain.md#4-inbound-asn-check-in-receiving-putaway-phase-5),
[03 §14](../handbook/03-database.md#14-phase-5-patterns-header-locks-cross-module-lock-order-workflow-checks),
[04 §13](../handbook/04-backend.md#13-state-machines-and-commandtx-phase-5),
[06 §11](../handbook/06-frontend.md#11-workflow-screens-phase-5); conventions (cross-module
rule corrected, see §5), glossary, architecture, demo script, READMEs, CHANGELOG.

---

## 3. Data flow walkthrough — receive, then put away

```mermaid
sequenceDiagram
  participant U as Receive panel (React)
  participant E as Express
  participant S as inbound.service
  participant P as postMovement
  participant D as PostgreSQL
  U->>E: POST /asns/:id/receipts {itemId, qty 1, condition DAMAGED} · Idempotency-Key
  E->>E: authenticate → requirePermission(inbound:receive) → validate(ReceiveSchema) → idempotency claim
  E->>S: receive(ctx, id, body)
  S->>D: BEGIN · SELECT asns … FOR UPDATE (status ARRIVED/RECEIVING? else 422)
  S->>D: asn_line for item? (else 422 ITEM_NOT_ON_ASN) · QUARANTINE bin of the warehouse
  S->>P: RECEIPT [+1 QUARANTINE], reference ASN-1001
  P->>D: lock bin/item FOR SHARE · balance FOR UPDATE · INSERT ledger · UPDATE balance
  S->>D: INSERT receipt_lines (movement_id) · UPDATE asns status RECEIVING (first receipt)
  S->>D: store response under the key · COMMIT
  E-->>U: 201 Asn (lines with good/damaged totals, receipts)
  U->>U: invalidate asn, asns, tasks, inventory · new key · focus qty
```

Putaway completion, later, as the operator:

```mermaid
sequenceDiagram
  participant U as Task page
  participant T as task.service
  participant D as PostgreSQL
  U->>T: POST /tasks/:id/complete {toLocationId A-01-02} · Idempotency-Key
  T->>D: BEGIN · SELECT asns FOR UPDATE · SELECT tasks FOR UPDATE
  T->>T: status OPEN/IN_PROGRESS? mine? target STORAGE + same warehouse? reason if ≠ suggestion?
  T->>D: postMovement MOVE [DOCK-01 −9, A-01-02 +9] (reference ASN-1001)
  T->>D: UPDATE tasks DONE · count unfinished tasks of the ASN = 0 → UPDATE asns CLOSED + audit
  T->>D: COMMIT
  T-->>U: 200 Task (DONE) · toast "Put away 9 × SKU-100 in A-01-02"
```

---

## 4. Key concepts introduced

| Concept                                             | Where to read                                                                          |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| ASN lifecycle, check-in, conditions, discrepancies  | [07 §4](../handbook/07-wms-domain.md#4-inbound-asn-check-in-receiving-putaway-phase-5) |
| State machine shared by UI and API                  | 07 §4.2, 04 §13.1                                                                      |
| Void = reverse posting                              | [ADR-0018](../adr/0018-inbound-asn-receipts-model.md)                                  |
| Generic tasks, claim/release, suggestion + override | [ADR-0019](../adr/0019-generic-tasks-and-putaway.md), 07 §4.5                          |
| Header-row lock, cross-module lock order            | 03 §14.1–14.2                                                                          |
| CHECKs that describe a workflow                     | 03 §14.3                                                                               |
| `commandTx`, services own transactions              | 04 §13.2–13.3, conventions §2                                                          |
| Workflow screens, one key per physical action       | 06 §11                                                                                 |

---

## 5. Why this design & how it scales

- **Receipts reuse `postMovement()`**: the receiving code only describes a movement. All the
  stock rules from Phase 4 (bin type, warehouse, tenant, lock order) apply for free.
- **`movement_id` on every receipt line** makes the inbound screens and the ledger two views of
  one truth, so supplier disputes are answered from the ASN screen.
- **The ASN row as a lock** keeps each delivery's workflow strictly ordered, while different
  deliveries never wait for each other.
- **Accept over-receipts, flag them**: refusing goods that are physically on the dock just makes
  people write them on paper. Refusing an unknown item is different: that is usually a wrong scan.
- **One `tasks` table** so Phase 6 picking reuses the queue, the claim logic and the screens.
- **Convention change**: the rule "a module may only call another module's service" could not
  express "finish the task and close its ASN in one transaction" (services open their own
  transactions). The rule is now "services own transactions; repositories compose", which is also
  what Phase 3–4 code already did with the audit and master-data repositories.
- **At 1,000 clients**: everything is tenant-scoped with composite FKs and
  `(org_id, status, id DESC)` indexes; the busiest lists ("open ASNs", "to do") stay small per
  tenant. EDI/CSV ASN import becomes a background job calling the same `create`. Multiple trucks
  per ASN, partial putaway and lots/expiry are additive columns or tables
  ([07 §4.7](../handbook/07-wms-domain.md#47-deferred-and-where-it-would-plug-in)).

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
pnpm db:seed
```

```powershell
pnpm dev
```

Open http://localhost:5173:

1. As `manager@…` → **Inbound**: ASN-1001, Open, 0 / 10. Open it.
2. **Check in**: carrier, trailer `TR-88`, dock `DOCK-01` → Arrived.
3. Receive panel: SKU-100 is pre-filled; qty **9**, Good → Receive. Then qty **1**, Damaged.
   Lines show 9 good / 1 damaged.
4. **Complete receiving** → preview shows SKU-100 damaged, variance 0 → confirm → Received,
   "1 putaway task(s) created". **Report** shows the same; Print hides the app chrome.
5. Sign out, sign in as `operator@…` → **Tasks** → "Put away 9 × SKU-100 DOCK-01 → A-01-02".
6. Open it → **Start** → scan `A-01-04`: "Why not A-01-02?" appears. Clear, scan `A-01-02`
   → **Confirm putaway** → Done.
7. **Inbound**: ASN-1001 Closed, 10 / 10. **Inventory → Stock**: A-01-02 = 9, QUARANTINE = 1.
   **Ledger**: 2 RECEIPT + 2 MOVE rows, reference ASN-1001.
8. `pnpm db:reset` puts ASN-1001 back to Open for the next rehearsal.

From Postman: every ✱ request needs header `Idempotency-Key: {{$guid}}`.

```powershell
pnpm check
```

### Results on 2026-12-28

- `pnpm check` green: format, lint, typecheck; tests shared **14**, web **14**, API **132**
  (19 new). `pnpm build` ok: ASN detail 14.3 kB, task page 5.2 kB, ASN list 3.4 kB, task list
  3.2 kB, each a lazy chunk.
- `wms_dev`: 6 migrations recorded; `db:seed` created ASN-1001 (Open); your users and stock
  untouched.
- Browser (throwaway stack on :3001/:5174 against `wms_test`, secrets deleted afterwards): steps
  1–7 above passed, including the override prompt for `A-01-04`. Ledger: RECEIPT +9 DOCK-01,
  RECEIPT +1 QUARANTINE, MOVE −9 DOCK-01 / +9 A-01-02, all with reference ASN-1001. Console:
  only the pre-sign-in 401s and one intentional 422 from an earlier step.

---

## 7. Common mistakes & debugging

| Symptom                                                      | Cause / fix                                                                                       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| 422 `ASN_INVALID_STATE` "ASN-1001 is OPEN"                   | Receiving before check-in, or editing after it. Follow the state machine (07 §4.2)                |
| 422 `ITEM_NOT_ON_ASN`                                        | Wrong scan, or the supplier sent an extra item: edit isn't possible after check-in, so note it    |
| 422 "no active QUARANTINE bin in MAIN"                       | Damaged receipt needs a QUARANTINE-type bin in that warehouse; create one in Master data          |
| 400 `OVERRIDE_REASON_REQUIRED`                               | Target bin ≠ suggested bin: send `overrideReason` (OTHER also needs a `note`)                     |
| 422 `INVALID_LOCATION_TYPE`                                  | Putaway target must be an active STORAGE bin in the task's warehouse                              |
| 409 `TASK_NOT_ASSIGNED`                                      | Someone else started the task. A manager can release it                                           |
| Task list empty after Complete                               | Nothing GOOD was received (ASN went straight to Closed), or the "To do" view hides DONE tasks     |
| `pnpm db:migrate` says "up to date" but the table is missing | Check `drizzle.__drizzle_migrations` has 6 rows and that `.env` points at the database you expect |

---

## 8. Self-check questions

1. Draw the ASN state machine. Why can't an Arrived ASN be edited?
2. Why does the service check the status **after** `SELECT … FOR UPDATE` and not before?
3. A receipt of 1 damaged unit: which tables get a row, and how are they linked?
4. Why is a void a new movement instead of deleting the receipt?
5. Why are over-receipts accepted but items not on the ASN refused?
6. Two operators finish the last two putaway tasks at the same instant. Walk through the locks
   and explain why the ASN closes exactly once.
7. Why must every inbound command lock ASN → task → balances in that order?
8. Why is `Idempotency-Key` required for check-in but not for creating an ASN?
9. The suggested bin is full. What does the operator do, and what does the supervisor see later?
10. Why does the task service call inbound **repository** functions rather than the inbound
    service?

---

## 9. What's next

**Phase 6 — Outbound**: sales orders, allocation (reserve stock, partial allocation), pick tasks
in the same `tasks` table, staging, shipment with carrier and tracking number, packing slip; PICK
and SHIP movements through `postMovement()`.
