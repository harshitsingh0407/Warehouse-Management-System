# Phase 6 — Outbound: sales order, allocate, pick, ship

- **Date:** 2026-12-28
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16 on port 5435)
- **Commits:** none yet (by decision)

---

## 1. Goal

The second half of the client story (demo rows 8–10): a customer orders, the warehouse promises
stock, an operator picks it to the dock and it leaves on a truck, with every unit traceable.
Concretely:

- **sales orders** with lines, editable while Open;
- **allocation** = reservation: home bin first, then path order, storage bins only; partial
  allocation and "allocate again";
- **release to picking**: one PICK task per reservation, bin → staging;
- **picking** with two scans (bin, item), wrong scans refused, reservation travels with the stock;
- a **"Next task"** queue that never gives two pickers the same task;
- **ship** with carrier and tracking number; **packing slip** to print;
- all safe against double taps, retries and many people working at once.

---

## 2. What changed

### `packages/shared`

| File              | Change                                                                                                                                                                                                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/outbound.ts` | **New.** Order statuses + labels, `ORDER_TRANSITIONS`, `canOrderTransition`, `ORDER_ALLOCATABLE`, allocation statuses, read models (order line with ordered / allocated / picked / shipped, allocation, shipment, order summary + detail), list query, Create / Update / Ship commands, `PackingSlipSchema` |
| `src/tasks.ts`    | `TASK_TYPES` = PUTAWAY, PICK + `TASK_TYPE_LABELS`; `TaskSchema.order`; list filter `orderId`; `CompletePickSchema`, `NextTaskSchema`, `NextTaskResponseSchema`                                                                                                                                              |
| `src/errors.ts`   | `ORDER_INVALID_STATE`, `NOTHING_TO_ALLOCATE`, `WRONG_LOCATION`, `WRONG_ITEM`                                                                                                                                                                                                                                |
| `src/rbac.ts`     | `outbound:read` (everyone), `outbound:manage` (manager+); `outbound:fulfil` already existed (operator+)                                                                                                                                                                                                     |
| tests             | `outbound.test.ts` (state machine, duplicate item path), rbac outbound case                                                                                                                                                                                                                                 |

### `apps/api` — database

| File                                                     | Purpose                                                                                                                                                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/db/schema/outbound.ts`                              | **New.** `orders` (number unique per org, status CHECK, "shipped ⇒ shipped_at" CHECK), `order_lines` (one per item, qty > 0), `allocations` (bin FK incl. warehouse), `shipments` (one per order) |
| `src/db/schema/tasks.ts`                                 | Type PICK; `order_id`, `allocation_id` FKs; `tasks_source_ck` (PUTAWAY ⇒ ASN, PICK ⇒ order + allocation); index `(org_id, order_id)`                                                              |
| `drizzle/0006_outbound_orders_allocations_shipments.sql` | Generated                                                                                                                                                                                         |
| `seed-data/orders.csv`, `src/db/seed/order-seed.ts`      | SO-5001 (CUST-1001, MAIN, 2 × SKU-100), created through the service; skipped if it exists                                                                                                         |

### `apps/api` — code

| Path                                        | Purpose                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `modules/inventory/inventory.posting.ts`    | `allocatedDelta` per line; new `lockStock()` and `reserveStock()`; on hand may never drop below allocated                                              |
| `modules/inventory/inventory.repository.ts` | `setOnHand` → `setBalance({ onHand, allocated })`                                                                                                      |
| `modules/outbound/outbound.repository.ts`   | **New.** Order list / views / lock, lines, allocations (+ view with task id), allocation candidates, staging bin, staged stock, task counts, shipments |
| `modules/outbound/outbound.service.ts`      | **New.** list, get, create, update, allocate, release, cancel, ship, packingSlip; audit events `outbound.order.*`                                      |
| `modules/outbound/outbound.routes.ts`       | **New.** `/orders` endpoints (table below)                                                                                                             |
| `modules/tasks/task.repository.ts`          | Joins orders; `orderId` filter; `countUnfinishedTasks` by ASN or order; `findMyTaskInProgress`, `lockNextOpenTask` (`SKIP LOCKED`)                     |
| `modules/tasks/task.service.ts`             | Rewritten: per-type permissions, `next`, body validated per type, `completePick` (scan checks, PICK movement, last pick ⇒ order PICKED)                |
| `modules/tasks/task.routes.ts`              | `requireAnyPermission` guards, `POST /tasks/next`                                                                                                      |
| `middleware/require-permission.ts`          | New `requireAnyPermission(...anyOf)`                                                                                                                   |
| `modules/inbound/inbound.service.ts`        | `loadAsn` queries run sequentially (see §5)                                                                                                            |
| `app.ts`                                    | Mounts `/orders`                                                                                                                                       |

Endpoints (all under `/api/v1`, ✱ = `Idempotency-Key` required):

| Method & path                       | Permission                             | Does                                                          |
| ----------------------------------- | -------------------------------------- | ------------------------------------------------------------- |
| `GET /orders`, `GET /orders/:id`    | `outbound:read`                        | List (status, customer, search, cursor) / detail              |
| `GET /orders/:id/packing-slip`      | `outbound:read`                        | Read model for printing                                       |
| `POST /orders`, `PATCH /orders/:id` | `outbound:manage`                      | Create / edit while Open (`version`)                          |
| `POST /orders/:id/allocate` ✱       | `outbound:manage`                      | Reserve stock → Allocated / Partially allocated               |
| `POST /orders/:id/release` ✱        | `outbound:manage`                      | Create PICK tasks → Picking                                   |
| `POST /orders/:id/cancel` ✱         | `outbound:manage`                      | Give reservations back → Cancelled (`version`)                |
| `POST /orders/:id/ship` ✱           | `outbound:fulfil`                      | SHIP movement, shipment row → Shipped                         |
| `GET /tasks`, `GET /tasks/:id`      | `inbound:read` or `outbound:read`      | Queue (type, status, asnId, orderId, mine) / detail           |
| `POST /tasks/next`                  | `inbound:receive` or `outbound:fulfil` | My task in progress, else claim the oldest open one           |
| `POST /tasks/:id/claim`, `/release` | same, checked per type in the service  | Take / give back                                              |
| `POST /tasks/:id/complete` ✱        | same, checked per type in the service  | PICK: `{scannedLocationId, scannedItemId}`; PUTAWAY as before |

### `apps/api` — tests (+15)

`modules/outbound/outbound.int.test.ts` (14): the whole demo story incl. wrong-bin and wrong-item
scans, ledger rows, packing slip address, reconcile and audit events; role matrix; tenant
isolation; customer / number validation; strategy (home bin first); nothing to allocate (dock
stock ignored); partial → allocate again → release as is → short ship (slip shows short 7);
**reservations block moves and adjustments**; **three orders racing for 5 units**; idempotent
allocate replay; cancel gives reservations back, cancel while picking refused; order turns PICKED
only on the last pick, ship before picked refused; claim / release by a manager; **four pickers
pressing "Next task" at once get four different tasks**. `db/seed/seed.int.test.ts` (+1): SO-5001
once, not on re-run.

### `apps/web`

| Path                                       | Purpose                                                                                                                     |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `features/outbound/api.ts`                 | `useOrders`, `useOrder`, `usePackingSlip`, `useSaveOrder`, `useOrderCommand` (allocate / release / cancel / ship with keys) |
| `features/outbound/orders-page.tsx`        | List with status filter, search, allocated / ordered, paging                                                                |
| `features/outbound/order-form-dialog.tsx`  | New / edit order with line editor; server field errors under the right line                                                 |
| `features/outbound/order-detail-page.tsx`  | Timeline, lines, reservations with task links, buttons by state + role, ship dialog, shipment box                           |
| `features/outbound/packing-slip-page.tsx`  | Print page                                                                                                                  |
| `features/outbound/order-status-badge.tsx` | Coloured status                                                                                                             |
| `features/tasks/api.ts`                    | `useNextTask`; completion accepts pick or putaway bodies; invalidates orders too                                            |
| `features/tasks/tasks-page.tsx`            | Type label, "For" column (ASN or order), order filter chip, **Next task** button                                            |
| `features/tasks/task-page.tsx`             | `PickScreen`: big "Go to" bin, scan bin + item with instant warnings, Confirm pick, Next task                               |
| `features/auth/require-auth.tsx`           | `RequirePermission` accepts a list ("any of")                                                                               |
| `app/router.tsx`, `app/root-layout.tsx`    | Lazy `/outbound`, `/outbound/:id`, `/outbound/:id/packing-slip`; Outbound nav; Tasks for either side                        |

### Docs

ADR [0020](../adr/0020-reservations-and-allocation-strategy.md) and
[0021](../adr/0021-order-lifecycle-pick-tasks-and-shipping.md); handbook
[07 §5](../handbook/07-wms-domain.md#5-outbound-from-sales-order-to-truck-phase-6),
[03 §15](../handbook/03-database.md#15-phase-6-patterns-reservations-read-then-lock-skip-locked),
[04 §14](../handbook/04-backend.md#14-outbound-patterns-phase-6),
[06 §12](../handbook/06-frontend.md#12-scan-to-confirm-and-work-queue-screens-phase-6);
conventions, glossary, architecture, demo script rows 8–10, READMEs, CHANGELOG. Corrected the
Phase 5 docs that called `ASN_INVALID_STATE` a 409 (it is 422).

---

## 3. Data flow walkthrough — allocate, pick, ship

Allocate (manager):

```mermaid
sequenceDiagram
  participant U as Order page (React)
  participant E as Express
  participant S as outbound.service
  participant R as reserveStock
  participant D as PostgreSQL
  U->>E: POST /orders/:id/allocate · Idempotency-Key
  E->>E: authenticate → requirePermission(outbound:manage) → validate → idempotency claim
  E->>S: allocate(ctx, id)
  S->>D: BEGIN · SELECT orders … FOR UPDATE (OPEN / PARTIALLY_ALLOCATED? else 422)
  S->>D: still-to-reserve per line · candidate bins (no lock): home bin, then path
  S->>R: lines [A-01-03 +40, A-01-04 +5]
  R->>D: balances FOR UPDATE (sorted) · re-check 0 ≤ allocated ≤ on hand · UPDATE allocated
  S->>D: INSERT allocations (ACTIVE) · UPDATE orders status ALLOCATED · audit
  S->>D: store response under the key · COMMIT
  E-->>U: 200 Order · toast "all 45 unit(s) reserved"
```

Pick (operator), after Release created the tasks:

```mermaid
sequenceDiagram
  participant U as Pick screen
  participant T as task.service
  participant P as postMovement
  participant D as PostgreSQL
  U->>T: POST /tasks/next → oldest OPEN PICK, FOR UPDATE SKIP LOCKED, claimed
  U->>T: POST /tasks/:id/complete {scannedLocationId, scannedItemId} · Idempotency-Key
  T->>T: outbound:fulfil? body = CompletePickSchema?
  T->>D: BEGIN · SELECT orders FOR UPDATE · SELECT tasks FOR UPDATE
  T->>T: scanned bin = task bin? (else 422 WRONG_LOCATION) · item? (else 422 WRONG_ITEM)
  T->>P: PICK [A-01-03 −40 alloc −40, STAGING +40 alloc +40] (reference SO-5002)
  T->>D: task DONE · allocation PICKED · unfinished tasks of the order = 0 → order PICKED + audit
  T->>D: COMMIT
  T-->>U: 200 Task (DONE) · "Picked 40 × SKU-200 → STAGING" · Next task
```

Ship posts one SHIP movement for everything staged (`STAGING −45, allocated −45`), sets the
allocations SHIPPED, inserts the `shipments` row and sets the order SHIPPED, in one `commandTx`.

---

## 4. Key concepts introduced

| Concept                                                  | Where to read                                                                      |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Reservation vs movement, available = on hand − allocated | [ADR-0020](../adr/0020-reservations-and-allocation-strategy.md), 07 §5.3, 03 §15.1 |
| Allocation strategy, partial allocation                  | 07 §5.3                                                                            |
| Read without locks, then lock and re-check               | 03 §15.2                                                                           |
| Order state machine                                      | 07 §5.2, [ADR-0021](../adr/0021-order-lifecycle-pick-tasks-and-shipping.md)        |
| Scan to confirm                                          | 07 §5.4, 06 §12                                                                    |
| `FOR UPDATE SKIP LOCKED` work queue                      | 03 §15.4, 04 §14.3                                                                 |
| Moving a reservation with the stock                      | 04 §14.4                                                                           |
| Permissions that depend on the record (any-of guard)     | 04 §14.1                                                                           |
| One query at a time on a transaction client              | 04 §14.2, conventions §2                                                           |

---

## 5. Why this design & how it scales

- **Reservations are a number on the balance row**, so "available" is one column read on every
  screen, and every stock write (move, adjust, pick, ship) already locks that row: protecting
  reserved stock costs no extra query.
- **No ledger rows for a reservation**: the ledger answers "where did goods go", and a promise
  moved nothing. Picks and ships are real movements and go through `postMovement()` like
  everything else.
- **Staged goods stay reserved** (`allocatedDelta`), so nothing can take them off the lane
  between pick and ship.
- **Picking reuses the Phase 5 task system**: one list, one claim / release, one screen
  family. Adding PICK was a type value, two columns and a CHECK branch, not a subsystem.
- **`SKIP LOCKED`** is how a plain Postgres table becomes a work queue for hundreds of pickers,
  with no message broker.
- **Sequential queries in transactions**: `Promise.all` on one transaction client looked
  parallel but wasn't (one connection = one query at a time) and triggered a pg deprecation
  warning. `loadOrder`, `loadAsn` and the scan lookup now await one query after another.
- **Deviation from the plan**: the plan named an error code `PARTNER_NOT_CUSTOMER`. The build
  uses `BUSINESS_RULE_VIOLATION` with path `body.customerId` instead, the same way the ASN
  supplier check already works, so the web shows it under the Customer field with no new code.
- **At 1,000 clients**: orders, allocations and tasks are tenant-scoped with composite FKs and
  `(org_id, status, id DESC)` indexes; allocation reads one tenant's balances for one item;
  large wave allocations move to a background worker that calls the same `reserveStock()`.
  Backorders, several shipments per order, short picks and waves are additive
  ([07 §5.8](../handbook/07-wms-domain.md#58-deferred-and-where-it-would-plug-in)).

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

Open http://localhost:5173. Do the Phase 5 rows 1–7 first (SKU-100 must be put away in A-01-02),
then:

1. As `manager@…` → **Outbound** → SO-5001 (Open, 0 / 2) → **Allocate stock** → Allocated;
   Reservations: 2 from A-01-02. **Inventory → Stock**: A-01-02 on hand 9, allocated 2,
   available 7. (Before rows 1–7 the same button says "No stock is available…".)
2. **Release to picking** → "1 pick task(s) created", status Picking.
3. Sign in as `operator@…` → **Tasks** → **Next task** → "Pick 2 × SKU-100, go to A-01-02".
4. Scan `A-01-04` → red "Wrong bin". Clear, scan `A-01-02`, then `SKU-100` → **Confirm pick** →
   "Picked and in staging". Order is **Picked**.
5. Order → **Ship** → carrier `BlueDart`, tracking `BD123456789IN` → Shipped. **Packing slip** →
   Print shows only the slip.
6. **Inventory → Ledger**: 2 PICK rows (A-01-02 −2, STAGING +2) + 1 SHIP row (STAGING −2),
   reference SO-5001. Stock: A-01-02 = 7, STAGING gone.
7. `pnpm db:reset` puts everything back for the next rehearsal.

From Postman: every ✱ request needs header `Idempotency-Key: {{$guid}}`.

```powershell
pnpm check
```

### Results on 2026-12-28

- `pnpm check` green: format, lint, typecheck; tests shared **21**, web **14**, API **147**
  (15 new). `pnpm build` ok: order detail 9.5 kB, task page 9.6 kB, packing slip 4.3 kB, order
  list 3.4 kB, each a lazy chunk (main bundle warning unchanged, see 06 "At 1,000 clients").
- `wms_dev`: migration 0006 applied; `db:seed` created SO-5001 (Open); your users and stock
  untouched.
- Browser (throwaway stack on :3001/:5174 against `wms_test`, secrets deleted afterwards), using
  the seeded opening stock so the inbound rows weren't needed: SO-5001 → "No stock is
  available" toast; new order SO-5002 for 45 × SKU-200 → allocated 40 from home bin A-01-03 + 5
  from A-01-04, Stock showed allocated 40 / 5; release → 2 pick tasks; operator **Next task**
  claimed the A-01-03 task; wrong bin A-01-04 warned on screen _and_ refused by the API; right
  bin + item → picked; Next task → A-01-04 task; wrong item SKU-300 warned; picked; Next task →
  "No pick tasks waiting"; order Picked; ship with an empty carrier → "Carrier is required", then
  BlueDart + tracking → Shipped; packing slip with address and totals 45 / 45. Ledger: PICK
  −40/+40, PICK −5/+5, SHIP −45, all reference SO-5002; A-01-04 left with 7. Console: only the
  pre-sign-in 401s and the intentional 422s. Not clicked in the browser: Cancel (it uses a
  browser confirm dialog) and the partial-allocation path; both are covered by the integration
  tests.

---

## 7. Common mistakes & debugging

| Symptom                                                                  | Cause / fix                                                                                                           |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| 422 `NOTHING_TO_ALLOCATE`                                                | No available stock in active STORAGE bins of that warehouse. Dock / quarantine stock doesn't count: put it away first |
| Order stays Partially allocated                                          | Not enough stock. Receive more and **Allocate again**, or **Release as is** to ship short                             |
| 422 `ORDER_INVALID_STATE` "SO-5001 is Picking; …"                        | Edit / cancel / allocate after release. Follow the state machine (07 §5.2)                                            |
| 422 `INSUFFICIENT_STOCK` on a move or adjustment                         | The units are reserved for an order. Check the Stock page's Allocated column                                          |
| 422 `WRONG_LOCATION` / `WRONG_ITEM`                                      | Scanned bin or item ≠ the task's. Go to the bin shown in green and scan the right item                                |
| 403 on a pick task as a receiver-only user                               | PICK needs `outbound:fulfil`; PUTAWAY needs `inbound:receive` (checked per type)                                      |
| "Next task" says nothing is waiting                                      | No OPEN task of a type you may do. Was the order released? Is someone else's task IN_PROGRESS?                        |
| Ship button missing                                                      | Order not PICKED yet (a pick task is still open) or the user lacks `outbound:fulfil`                                  |
| pg warning "client.query() when the client is already executing a query" | `Promise.all` on a transaction client. Await the queries one by one                                                   |

---

## 8. Self-check questions

1. Why is allocating stock not a ledger movement, while picking is?
2. Available = ? Which write paths refuse to go below it, and where is that checked?
3. Allocation reads candidates without locks. Why is that safe? What would locking all candidates
   up front cost?
4. Three orders want the last 5 units at the same instant. Walk through the locks.
5. Why does the pick move the reservation to staging instead of releasing it?
6. What does `SKIP LOCKED` do, and why would plain `FOR UPDATE` make four pickers wait?
7. Why can't the `/tasks/:id/complete` route check the exact permission, and where is it checked?
8. Why did `Promise.all` inside a transaction not make anything faster?
9. An order for 10 has only 3 in stock. What are the manager's two options, and what does the
   packing slip show for each?
10. Why may an operator ship but not allocate?

---

## 9. What's next

**Phase 7 — Cycle counts**: blind counts of a bin (the operator doesn't see the expected
quantity), expected snapshot at count start, variance, manager approval posting an ADJUSTMENT
through `postMovement()`, recount on large variances; demo rows 11–12 (A-01-02 counted 6,
expected 7).
