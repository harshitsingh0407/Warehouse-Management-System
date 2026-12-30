# 07 — The WMS domain: master data, inbound, inventory ledger, outbound, counts

> 🟢 §1–2 written (Phase 3), §3 (Phase 4), §4 (Phase 5), §5 (Phase 6), §6 (Phase 7). 🟡 The demo trace and
> the scaling section are written in Phases 10–12.
> Domain words are defined in the [glossary](../glossary.md).

---

## 1. A warehouse in one picture

```
 truck ──▶ DOCK-01 ──▶ (check) ──▶ storage bins  ──▶ STAGING ──▶ SHIP-01 ──▶ truck
          RECEIVING        │       A-01-01 … B-01-02   (picked)    SHIPPING
                           └──▶ QUARANTINE (damaged goods)
```

Every physical place is a **location**. Locations form a tree inside a **warehouse**:

```
MAIN (warehouse)
├── DOCK-01          BIN   RECEIVING    where trucks unload
├── QUARANTINE       BIN   QUARANTINE   damaged/suspect goods, not sellable
├── STAGING          BIN   STAGING      picked orders wait here for the truck
├── SHIP-01          BIN   SHIPPING     outbound dock door
├── A                ZONE  STORAGE      "power tools"
│   └── A-01         AISLE
│       ├── A-01-01  BIN                ← stock lives only in BINs
│       ├── A-01-02  BIN                ← home bin of SKU-100
│       └── …
└── B                ZONE  STORAGE      "safety and consumables"
    └── B-01         AISLE
        └── B-01-01, B-01-02
```

Two separate ideas describe a location:

| Property           | Values                                            | Answers                                     |
| ------------------ | ------------------------------------------------- | ------------------------------------------- |
| **kind** (shape)   | ZONE › AISLE › RACK › LEVEL › BIN                 | Where is it in the tree? Can it hold stock? |
| **type** (purpose) | RECEIVING, STORAGE, STAGING, SHIPPING, QUARANTINE | What is it used for in the flow?            |

Rules enforced by the API (and tested):

- A child sits **strictly below** its parent's kind. Levels may be skipped (a bin directly under
  an aisle is fine), but never reversed (no zone inside a bin). A BIN has no children.
- Parent and child are in the **same warehouse** and the **same tenant**. A composite foreign
  key in the database enforces this even if the application had a bug (§2.3).
- `code`, `warehouse`, `parent` and `kind` are fixed after creation, because printed labels and
  the stored `path` depend on them. Name, type and active status can change.
- A location with active children can't be deactivated (422 `IN_USE`), and neither can a bin
  that still holds stock or an item with stock anywhere (Phase 4).

## 2. Master data

**Master data** = the slowly-changing reference records that every transaction points at.
Transactions (receipts, moves, picks) happen thousands of times a day; master data changes a
few times a week. Getting it right first makes every later phase simpler.

| Entity                        | Identified by                 | Notes                                                                |
| ----------------------------- | ----------------------------- | -------------------------------------------------------------------- |
| Warehouse                     | `code` (unique per org)       | Has a time zone: "today" and shift reports use the site's local time |
| Location                      | `code` (unique per warehouse) | Tree, see §1; `path` = codes from the root, e.g. `A/A-01/A-01-02`    |
| Item (SKU)                    | `sku` (unique per org)        | Unit of measure `EA` in v1; optional **home bin**; 0–10 barcodes     |
| Item barcode                  | the barcode (unique per org)  | Scanning must never be ambiguous: one barcode = one item             |
| Partner (supplier / customer) | `code` (unique per org)       | One table, `type` says which side; type is fixed after creation      |

### 2.1 Codes

Codes are what people type, scan and print, so they follow strict rules (shared `CodeSchema`):

- trimmed and **UPPER-CASED** on input: `a-01-02` typed on a phone = `A-01-02` on a label;
- letters, digits, `.`, `_`, `-`; max 40 characters; no `/`, because paths use it;
- unique per tenant (locations: per warehouse), enforced by a UNIQUE index, so two people
  creating `SKU-900` at the same moment can't both succeed.

### 2.2 Deactivate, never delete

Receipts, stock movements and orders reference master data forever. Deleting an item would
break history, so records are **deactivated** (`is_active = false`): hidden from pickers and
forms for new work, still visible in history and reports, and reactivatable. That's why the
API has no DELETE endpoints for master data.

### 2.3 Tenant safety in the schema

Every master-data table has `org_id`, and every query filters by the `orgId` from the signed
token ([ADR-0006](../adr/0006-multi-tenancy-shared-schema.md)). Phase 3 adds a second layer:
**composite foreign keys**.

```sql
-- a location must point at a warehouse of the SAME organization
FOREIGN KEY (org_id, warehouse_id) REFERENCES warehouses (org_id, id)
-- a parent must be in the same org AND the same warehouse
FOREIGN KEY (org_id, warehouse_id, parent_id) REFERENCES locations (org_id, warehouse_id, id)
```

Even if a future bug passed another tenant's warehouse id, PostgreSQL would reject the row
(test: "the database itself refuses a cross-tenant reference"). Details in
[03 §12](03-database.md#12-phase-3-patterns-composite-keys-pattern-indexes-keyset-savepoints).

### 2.4 Editing safely: versions and audit

- Every record has a `version`. Saving sends the version you loaded; if someone saved in
  between you get **409 `STALE_VERSION`** instead of silently overwriting their change
  ([ADR-0013](../adr/0013-optimistic-concurrency-version-column.md)).
- Every create and real change writes an audit row **in the same transaction**, with what
  changed: `{ "changes": { "name": { "from": "Drill", "to": "Cordless Drill 18V" } }, "source": "api" }`.

### 2.5 CSV import

The way real clients are onboarded ([ADR-0015](../adr/0015-csv-import-transaction-savepoints.md)).

| Resource   | Columns (* required)                                                           |
| ---------- | ------------------------------------------------------------------------------ |
| warehouses | code\*, name\*, timezone                                                       |
| locations  | warehouse\*, code\*, name, kind\*, type\*, parent                              |
| items      | sku\*, name\*, description, uom, homeLocation, warehouse, barcodes (`a\|b\|c`) |
| partners   | type\*, code\*, name\*, email, phone, addressLine1, city, postalCode, country  |

How a file is applied:

1. **Upsert by code**: a new code is created, an existing one updated, an identical one is
   reported "unchanged". Re-importing the same file is harmless.
2. **Column semantics**: a column **missing from the file** leaves that field alone; a column
   **present with an empty cell** clears an optional field (email, description, home bin…).
   Empty `timezone` / `uom` keep the current value or default.
3. **Order matters for trees**: a location's parent may be an existing location **or an earlier
   row** of the same file. List zones, then aisles, then bins.
4. **Preview first**: the UI always does a dry run. It runs the real import and rolls it back,
   so the preview is exact. Then you commit.
5. **All or nothing**: if any row fails on commit, nothing is saved (422 with every error).

Samples to try: [`docs/samples/`](../samples/) (`locations-zone-c.csv` imports cleanly;
`locations-with-errors.csv` shows one error of each kind).

### 2.6 Scanning and labels

Labels carry a **type prefix** so a scan is never ambiguous: `LOC:A-01-02`, `ITEM:SKU-100`,
`WH:MAIN`, `BP:ACME-TOOLS`. Without a prefix (a manufacturer barcode, a typed SKU), the lookup
searches SKUs, barcodes, location codes (all warehouses), warehouse codes and partner codes.
Several matches are possible, for example the same bin code in two warehouses, and the UI then
lists them. See [ADR-0008](../adr/0008-manual-code-entry-instead-of-scanner.md) and
[06 §10](06-frontend.md#10-the-scan-or-enter-input).

---

## 3. Inventory core: ledger, balances, movements

### 3.1 The question a WMS must always answer

"How many SKU-200 are in A-01-02, **and why**?" A spreadsheet can answer the first half. A WMS
must also answer the second, months later, when a customer disputes a delivery or an auditor
asks. So stock is kept the way a bank keeps money
([ADR-0005](../adr/0005-append-only-inventory-ledger.md)):

| Bank                       | WMS                                                        |
| -------------------------- | ---------------------------------------------------------- |
| Account                    | One **bin × item** (A-01-02 × SKU-200)                     |
| Statement line             | **Ledger entry**: +40, −5, −2 … with who, when and why     |
| Balance shown in the app   | **Balance** row: on hand 33, kept up to date automatically |
| Reversal, never an erasure | A compensating **adjustment**; entries are never edited    |

Open **Inventory → Ledger** in the app and read the running "Balance" column down the page:
every number on the Stock screen can be traced to the rows that produced it.

### 3.2 On hand, allocated, available

- **On hand**: physically in the bin.
- **Allocated**: reserved for customer orders but not yet picked (Phase 6).
- **Available = on hand − allocated**: what can still be promised or moved.

Stock that is allocated can't be adjusted or moved away: "Only 3 SKU-1 available in A-01 (10 on
hand, 7 allocated to orders)". The database enforces `0 ≤ allocated ≤ on_hand` too.

### 3.3 Movement types

| Type         | Meaning                                      | Lines (bin × item, signed)           | Phase |
| ------------ | -------------------------------------------- | ------------------------------------ | ----- |
| `ADJUSTMENT` | Manual correction **with a reason**          | one line, + or −                     | 4     |
| `MOVE`       | Bin → bin (putaway, replenishment, transfer) | two lines: −n source, +n destination | 4, 5  |
| `RECEIPT`    | Goods arrived from a supplier                | + into the dock / quarantine         | 5     |
| `PICK`       | Taken from a bin for an order                | −n bin, +n staging                   | 6     |
| `SHIP`       | Left the building                            | −n staging                           | 6     |

Every type is the same thing underneath: a **movement** = a list of signed lines, posted by
**one** function, `postMovement()` ([ADR-0017](../adr/0017-stock-posting-lock-order-and-double-entry.md)).
Later phases don't write stock; they describe a movement and hand it over.

**Adjustment reasons:** `INITIAL_STOCK` (go-live / demo seed), `FOUND`, `LOST`, `DAMAGED`,
`COUNT_VARIANCE` (from cycle counts, Phase 7), `DATA_CORRECTION`. Managers filter the ledger by
them, and shrinkage reports group by them.

### 3.4 The rules every movement obeys

1. Stock lives only in an **active BIN** (not in a zone or aisle), for an **active item**, of
   **this tenant**.
2. All lines of a movement are in **one warehouse** (moving between sites is a transfer order,
   later).
3. On hand never goes below 0 nor below allocated → 422 `INSUFFICIENT_STOCK`.
4. Every change is a ledger row plus a balance update **in one transaction**: both or neither.
5. Concurrent movements on the same bins **queue** (row locks in a fixed order): no lost
   updates, no deadlocks (handbook [03 §13](03-database.md#13-phase-4-patterns-append-only-triggers-row-locks-deadlocks)).
6. Every stock POST carries an `Idempotency-Key`. A retried request posts once
   ([ADR-0016](../adr/0016-idempotency-keys-for-stock-changes.md)).
7. A bin or item that holds stock can't be deactivated (422 `IN_USE`).

### 3.5 Who may do what

| Action                 | Permission            | Roles                    |
| ---------------------- | --------------------- | ------------------------ |
| See stock and ledger   | `inventory:read`      | everyone (incl. viewer)  |
| Move stock bin → bin   | `inventory:move`      | operator, manager, admin |
| Adjust (+/− w/ reason) | `inventory:adjust`    | manager, admin           |
| Run reconciliation     | `inventory:reconcile` | admin                    |

Operators move goods (physical work); only managers change quantities without a physical
movement, which is where fraud and mistakes hide. That's why adjustments need a reason.

### 3.6 Reconciliation

`GET /inventory/reconcile` recomputes SUM(ledger) per bin × item and compares it with the
balances. It should always say `ok: true`. A mismatch means a bug wrote one table without the
other, and it is logged at error level. In production this runs nightly; at scale it runs
per month partition or incrementally since the last check.

### 3.7 At 1,000 clients

- The ledger is the fastest-growing table: **partition by month**, archive old partitions,
  keep balances hot (they stay small: bins × items in use).
- **Lots and expiry** add `lot_code` to both tables and to the balance key (deferred from v1).
- **Units of measure** (case = 12 EA) convert at the edge. The ledger stays in the base unit.
- **Snapshots** (stock as of a date) are computed from the ledger, the reason it is kept forever.

## 4. Inbound: ASN, check-in, receiving, putaway (Phase 5)

Decisions: [ADR-0018](../adr/0018-inbound-asn-receipts-model.md) (ASN and receipts) and
[ADR-0019](../adr/0019-generic-tasks-and-putaway.md) (tasks and putaway).

### 4.1 The story in warehouse words

1. The supplier sends an **ASN** (advance shipping notice): "ASN-1001: 10 × SKU-100, arriving
   Tuesday". A manager types it in (Inbound → New ASN). Status **Open**.
2. The truck arrives. At the gate someone **checks it in**: carrier, trailer number, dock door
   (a DOCK bin). Status **Arrived**. From now on the truck's details are on the ASN.
3. The dock crew counts what comes off the truck and **receives** it line by line: "9 good,
   1 damaged". Good stock lands in the **dock bin**; damaged stock goes to **QUARANTINE**, where it
   counts as on hand but will never be picked. Status **Receiving**.
4. A wrong scan is fixed with **Void**: the system posts the opposite movement, so the ledger
   shows both the mistake and the correction.
5. The supervisor presses **Complete receiving** and sees the **discrepancies** first (short,
   over, damaged). Completing creates one **putaway task** per item × dock bin of good stock.
   Status **Received** (or **Closed** straight away if nothing good arrived).
6. An operator opens **Tasks**, starts the task ("claims" it), walks to the **suggested bin**
   (the item's home bin), scans it and confirms. The stock moves dock → bin.
7. When the last putaway task is done, the ASN becomes **Closed** on its own.

### 4.2 The ASN state machine

```mermaid
stateDiagram-v2
  [*] --> OPEN: create
  OPEN --> ARRIVED: check in
  OPEN --> CANCELLED: cancel
  ARRIVED --> RECEIVING: first receipt
  ARRIVED --> CLOSED: complete (nothing good)
  RECEIVING --> RECEIVED: complete (tasks created)
  RECEIVING --> CLOSED: complete (nothing good)
  ARRIVED --> RECEIVED: complete
  RECEIVED --> CLOSED: last putaway done
  CLOSED --> [*]
  CANCELLED --> [*]
```

The map of allowed moves is `ASN_TRANSITIONS` in
[`packages/shared/src/inbound.ts`](../../packages/shared/src/inbound.ts). The API refuses
anything else with 422 `ASN_INVALID_STATE`; the web reads the same map to decide which buttons
to show. Only **Open** ASNs can be edited or cancelled: once a truck is at the door the
paperwork is frozen.

### 4.3 What each action writes

| Action           | Tables written                                                                 | Ledger                   |
| ---------------- | ------------------------------------------------------------------------------ | ------------------------ |
| Create / edit    | `asns`, `asn_lines` (replaced on edit), `audit_events`                         | —                        |
| Check in         | `asns` (carrier, trailer, dock, arrived at/by, status)                         | —                        |
| Receive          | `receipt_lines` (+ `movement_id`), `asns.status` on the first receipt          | 1 RECEIPT row            |
| Void             | `receipt_lines` (voided at/by, `void_movement_id`)                             | 1 opposite RECEIPT row   |
| Complete         | `tasks` (one per item × dock bin), `asns.status`                               | —                        |
| Complete putaway | `tasks` (DONE, to bin, reason), `asns.status` = CLOSED if it was the last task | 2 MOVE rows (dock → bin) |

Every row with a quantity points at the ledger movement that made it, so the discrepancy report,
the ASN screen and Inventory → Ledger can never disagree.

### 4.4 Discrepancies

`discrepancyFlags(expected, good, damaged)` (shared, so the Complete dialog previews exactly
what the server will report):

- **SHORT**: good + damaged < expected (some units never arrived);
- **OVER**: good + damaged > expected (supplier sent extra; we accept and flag it);
- **DAMAGED**: damaged > 0.

Variance = good + damaged − expected. An item that is not on the ASN is refused
(`ITEM_NOT_ON_ASN`): in practice that is almost always a wrong scan.

### 4.5 Putaway tasks

- **Suggested bin** = the item's home bin, if it is an active STORAGE bin in the same
  warehouse; otherwise no suggestion and the operator chooses.
- **Claim** (Start) assigns the task to you. Nobody else can complete it; a manager can
  **release** it back to the queue.
- **Override**: scanning a different bin is allowed, but the operator must say why (bin full,
  damaged, blocked, other + note). The override is audited (`task.putaway.overridden`) so a
  supervisor can see which home bins are too small.
- The target must be a STORAGE bin: putting stock back on a dock or into quarantine by mistake
  is refused (`INVALID_LOCATION_TYPE`).

### 4.6 Who may do what

| Permission        | Roles                    | Allows                                                                        |
| ----------------- | ------------------------ | ----------------------------------------------------------------------------- |
| `inbound:read`    | everyone (incl. viewer)  | ASN list/detail, discrepancy report, task list                                |
| `inbound:receive` | operator, manager, admin | check in, receive, void, complete receiving; claim/complete/release own tasks |
| `inbound:manage`  | manager, admin           | create/edit/cancel ASNs, release anyone's task                                |

### 4.7 Deferred, and where it would plug in

- **ASN CSV import / EDI 856**: reuses the CSV pipeline (ADR-0015) and the same `create` service.
- **Several trucks per ASN**: a `receipts` header table; receipt lines gain `receipt_id`.
- **Partial putaway** (split a task): a task gets `qty_done`; completion posts the partial MOVE.
- **Lots / expiry, LPNs (pallet ids), receiving labels**: extend receipt lines and the balance key.
- **At 1,000 clients**: inbound tables are tenant-scoped with `(org_id, status, id DESC)` indexes,
  so each tenant's "open ASNs" and "to do" lists stay small index scans; EDI ingestion moves to a
  background worker.

## 5. Outbound: from sales order to truck (Phase 6)

Outbound is inbound in reverse: a customer orders, we **reserve** stock, someone **picks** it
to a staging lane by the door, and it is **shipped**. Decisions:
[ADR-0020](../adr/0020-reservations-and-allocation-strategy.md) (reservations) and
[ADR-0021](../adr/0021-order-lifecycle-pick-tasks-and-shipping.md) (lifecycle, picks, shipping).

### 5.1 Words first

| Word                     | Meaning here                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| **Sales order**          | "Customer CUST-1001 wants 45 × SKU-200 from warehouse MAIN." Header + lines (one line per item).               |
| **Allocation**           | A **reservation**: "40 of the units in A-01-03 belong to SO-5002". Stock does not move; it is just spoken for. |
| **Available**            | on hand − allocated. What the next order (or a move, or an adjustment) may still use.                          |
| **Release (to picking)** | The manager says "go": one **pick task** per allocation is created.                                            |
| **Staging**              | A bin by the dock (type STAGING) where picked goods wait for the truck.                                        |
| **Short ship**           | Shipping less than ordered. v1 has no backorders: the rest is simply not sent, and the slip says so.           |

### 5.2 The order's life

```mermaid
stateDiagram-v2
  [*] --> OPEN: create
  OPEN --> ALLOCATED: allocate (all reserved)
  OPEN --> PARTIALLY_ALLOCATED: allocate (some reserved)
  PARTIALLY_ALLOCATED --> PARTIALLY_ALLOCATED: allocate again
  PARTIALLY_ALLOCATED --> ALLOCATED: allocate again (rest found)
  ALLOCATED --> PICKING: release
  PARTIALLY_ALLOCATED --> PICKING: release as is
  PICKING --> PICKED: last pick done
  PICKED --> SHIPPED: ship
  OPEN --> CANCELLED: cancel
  ALLOCATED --> CANCELLED: cancel (reservations given back)
  PARTIALLY_ALLOCATED --> CANCELLED: cancel
  SHIPPED --> [*]
  CANCELLED --> [*]
```

`ORDER_TRANSITIONS` in [`packages/shared/src/outbound.ts`](../../packages/shared/src/outbound.ts)
is the map; the API answers anything else with **422 `ORDER_INVALID_STATE`** and the order
screen shows only buttons the map allows. Only **Open** orders can be edited. Cancel stops at
PICKING: once goods are moving, "cancel" would mean putting them back (deferred).

### 5.3 Allocation: which bin gives the stock

`allocate` looks at every **active STORAGE bin of the order's warehouse** with available > 0
and takes, per item:

1. the item's **home bin** first (it is restocked there, so emptying it is cheapest);
2. then other bins in **path order** (the bin's place in the hierarchy, e.g. `A/A-01/A-01-04`:
   zone, then aisle, then bin, roughly the walk through the building);
3. as much as each bin has, until the line is covered.

Dock, staging and quarantine bins are never used: stock on a dock is not put away yet, and
quarantine stock is not sellable. Nothing reservable at all → **422 `NOTHING_TO_ALLOCATE`**.
Some but not all → PARTIALLY_ALLOCATED: receive more and "Allocate again" (it only adds), or
"Release as is" and ship short.

Under the hood ([ADR-0020](../adr/0020-reservations-and-allocation-strategy.md)):
`reserveStock()` locks the chosen balance rows (same lock order as every stock write) and
raises `inventory_balances.allocated`; it re-checks `0 ≤ allocated ≤ on hand` under the lock,
so three orders racing for the last 5 units can't reserve 15 (a test proves it).
**Reservations protect stock everywhere**: a move or adjustment that would take reserved units
is refused with `INSUFFICIENT_STOCK`.

### 5.4 Picking, scan to confirm

- Release creates one **PICK task** per allocation: from the allocation's bin to the
  warehouse's **first STAGING bin** (by code; one lane per warehouse in v1).
- **Next task** (`POST /tasks/next`) gives the operator the task they are already doing, or
  claims the oldest open one. `FOR UPDATE SKIP LOCKED` lets four pickers press it at the same
  moment and get four different tasks, without waiting on each other (tested).
- The pick screen asks for **two scans**: the bin, then the item. Wrong bin → `WRONG_LOCATION`,
  wrong item → `WRONG_ITEM` (422, shown under the field; the screen also warns before sending).
  This is the classic "scan to confirm" that stops wrong-item shipments.
- Confirm posts one **PICK movement** (2 ledger rows: −N in the bin, +N in staging) and moves
  the **reservation with the stock** (`allocatedDelta`), so staged goods stay reserved for this
  order and nobody else can take them off the lane.
- The **last** pick of the order sets it to PICKED.

### 5.5 Shipping and the packing slip

- **Ship** (operator: it's floor work) needs a carrier and optionally a tracking number. One
  **SHIP movement** removes the staged units and their reservation (1 ledger row per staged
  item, negative), allocations become SHIPPED and one `shipments` row is written.
- The **packing slip** is a print page (`/outbound/:id/packing-slip`): ship-to address, lines
  with ordered / shipped / short, totals. The browser's "Save as PDF" covers PDFs.

### 5.6 What each action writes

| Action        | Tables written                                                              | Ledger                          |
| ------------- | --------------------------------------------------------------------------- | ------------------------------- |
| Create / edit | `orders`, `order_lines` (replaced on edit), `audit_events`                  | —                               |
| Allocate      | `allocations` (ACTIVE), `inventory_balances.allocated` ↑, `orders.status`   | — (a reservation is not a move) |
| Release       | `tasks` (one PICK per allocation), `orders.status` = PICKING                | —                               |
| Cancel        | `allocations` → RELEASED, `inventory_balances.allocated` ↓, `orders.status` | —                               |
| Complete pick | `tasks` (DONE), `allocations` → PICKED, balances (on hand + allocated move) | 2 PICK rows (bin → staging)     |
| Ship          | `shipments`, `allocations` → SHIPPED, balances ↓, `orders.status` = SHIPPED | 1 SHIP row per staged item      |

### 5.7 Who may do what

| Permission        | Roles                    | Allows                                                            |
| ----------------- | ------------------------ | ----------------------------------------------------------------- |
| `outbound:read`   | everyone (incl. viewer)  | order list/detail, packing slip, pick tasks in the task list      |
| `outbound:fulfil` | operator, manager, admin | next task, claim/complete/release own pick tasks, **ship**        |
| `outbound:manage` | manager, admin           | create/edit/allocate/release/cancel orders, release anyone's task |

The task list now holds both types, so the Tasks page opens with `inbound:read` **or**
`outbound:read` (API: `requireAnyPermission`), and the service checks the permission that
matches each task's type (put-away → inbound, pick → outbound).

### 5.8 Deferred, and where it would plug in

- **Backorders**: a short line spawns a new order line pointing at the original.
- **Several shipments per order** (split by truck or by date): drop the one-shipment-per-order
  unique key; allocations get a `shipment_id`.
- **Short picks** (bin had less than the system said): pick task gets `qty_done` + a reason,
  and triggers a cycle count of that bin (Phase 7 plugs in here).
- **Cancel after picking**: a "return to stock" task that reverses the PICK movement.
- **Waves / batch picking**: group tasks from many orders into one walk; tasks gain `wave_id`.
- **Carriers / labels / EDI 940-945, order CSV import, pack stations**: adapters around the same
  `create` and `ship` services.
- **At 1,000 clients**: orders and allocations are tenant-scoped with `(org_id, status, id DESC)`
  indexes; `SKIP LOCKED` keeps the queue fast with hundreds of pickers; allocation for big
  waves moves to a background worker.

## 6. Cycle counts (Phase 7)

### 6.1 Why count at all

The ledger says what _should_ be on a shelf. Reality drifts: a unit is dropped and thrown away,
two look-alike items are swapped, a picker grabs from the bin next door. A **full stock-take**
(close the warehouse, count everything) fixes that once a year and costs a day of work. A
**cycle count** counts a few bins at a time, every day, while the warehouse keeps working. Over a
month every bin gets counted, and errors are found while someone still remembers why.

In this app a manager creates a count (number **CC-0001**, generated per organization) for one
or more bins. Each bin becomes one **COUNT task** in the normal task queue, so operators get it
from **Next task** like a put-away or a pick. Countable bins are active **STORAGE** and
**QUARANTINE** bins (dock, staging and shipping lanes hold goods in transit, which a count would
always find "wrong"). A bin can be in only one open count at a time (`BIN_ALREADY_IN_COUNT`).

### 6.2 Blind counting

The count screen shows the bin and nothing else: no item list, no expected quantity. The
operator scans the bin, then scans each item and types how many there are (scanning the same item
again adds to it). An empty bin is confirmed with "Confirm: bin is empty".

Why blind? If the screen says "expect 40", a tired person counts to roughly 40 and types 40. A
blind count records what is actually there. The API enforces this: for anyone without
`counts:approve`, the expected quantity and the difference are simply **not in the response**,
so no screen or browser tool can show them ([ADR-0022](../adr/0022-blind-cycle-counts-snapshot-and-stale-check.md)).

### 6.3 Expected is a snapshot taken at submit

"Expected" is not read when the count is created. It is read **when the operator submits the
bin**, under a row lock on that bin's balances, in the same transaction that saves the counted
numbers. The count is created at 9:00 and the bin counted at 11:00; the picks in between already
changed the system number, so comparing with the 9:00 number would make every pick look like a
loss. Locking the balances for those milliseconds means no pick or put-away can slip between
"read expected" and "save counted".

Each submit writes one **count line** per item: every item the system thinks is there (on hand
above 0) plus every item the operator scanned. An item not found is counted 0; an item found where
the system expected nothing has expected 0.

### 6.4 Review: variance, recount suggestions, stale bins

When the last bin is counted, the count moves to **In review** and the manager sees, per bin and
item, expected / counted / **variance** (counted − expected). A line is flagged **recount
suggested** when the difference is at least 5 units, more than 10 %, or the item was found where
none was expected (`recountSuggested()` in `@wms/shared`). The manager may tick bins and press
**Recount**: their current lines become SUPERSEDED (kept for history as "earlier attempts") and a
new blind task is created; the count goes back to Counting.

The warehouse is **not frozen** while a count waits for review. Instead, approval re-checks every
bin: if on hand changed since the snapshot, or a new item arrived in the bin, the count is
**stale** (422 `COUNT_STALE`) and the manager orders a recount of that bin. A new reservation does
_not_ make it stale: reserving is a promise, not a movement.

### 6.5 Approval and separation of duties

**Approve** posts one **ADJUSTMENT** movement per bin with a difference (reason
`COUNT_VARIANCE`, reference CC-0001) through `postMovement()`, the same path as a manual
adjustment, so the ledger explains every unit. Bins without a difference are approved with no
movement. The count becomes **Closed**.

Two refusals protect the stock figure:

- **Separation of duties** (also called maker / checker): the person who counted a bin may not
  approve the count, even when they are a manager. Otherwise one person could hide a theft by
  counting low and approving it. 403 `SELF_APPROVAL`.
- **Below reserved**: if the counted quantity is lower than what is already promised to orders,
  approval is refused and the message names the orders (e.g. SO-5001), so the manager can
  deallocate first. 422 `INSUFFICIENT_STOCK`.

### 6.6 The count's life

```mermaid
stateDiagram-v2
  direction LR
  [*] --> COUNTING: create (one COUNT task per bin)
  COUNTING --> REVIEW: last bin counted
  REVIEW --> COUNTING: recount some bins
  REVIEW --> CLOSED: approve (ADJUSTMENT per bin with a variance)
  COUNTING --> CANCELLED: cancel
  REVIEW --> CANCELLED: cancel
  CLOSED --> [*]
  CANCELLED --> [*]
```

Each bin inside a count also shows a derived status: **Pending** (its latest task is open or in
progress), **Counted**, **Approved** (count closed) or **Cancelled**. Count lines are COUNTED →
APPROVED, or SUPERSEDED by a recount.

### 6.7 What each action writes

| Action      | Tables written                                                                         | Ledger                               |
| ----------- | -------------------------------------------------------------------------------------- | ------------------------------------ |
| Create      | `org_sequences` (next number), `counts` (COUNTING), `tasks` (one COUNT per bin), audit | —                                    |
| Count a bin | `count_lines` (expected snapshot + counted), `tasks` DONE, maybe `counts` → REVIEW     | —                                    |
| Recount     | `count_lines` → SUPERSEDED, new `tasks`, `counts` → COUNTING                           | —                                    |
| Approve     | `count_lines` → APPROVED (+ movement id), `counts` → CLOSED, balances                  | 1 ADJUSTMENT per bin with a variance |
| Cancel      | open COUNT `tasks` → CANCELLED, `counts` → CANCELLED                                   | —                                    |

### 6.8 Who may do what

| Permission       | Roles                    | Allows                                                      |
| ---------------- | ------------------------ | ----------------------------------------------------------- |
| `counts:read`    | everyone (incl. viewer)  | count list and detail (blind), COUNT rows in Tasks          |
| `counts:perform` | operator, manager, admin | Next task / claim / complete COUNT tasks                    |
| `counts:approve` | manager, admin           | create, see expected and variance, recount, approve, cancel |

### 6.9 Deferred, and where it would plug in

- **ABC classes / scheduled counts**: fast movers counted weekly, slow ones quarterly; a
  scheduler calls the same `create()`.
- **Count triggered by a short pick** (§5.8): the pick service creates a one-bin count.
- **Tolerances that auto-approve** small differences: a per-tenant setting checked in `approve`.
- **Inventory accuracy KPI** (bins with zero variance ÷ bins counted): now on the dashboard
  (Phase 9, §7.2).

## 7. Warehouse KPIs on the dashboard (Phase 9)

A KPI (key performance indicator) is a number a manager checks every day to know whether the
warehouse is healthy. Each one below says what it measures, how we compute it, and how real
warehouses use it.

### 7.1 Stock tiles

| Tile                  | Our definition                                                           | Why managers care                                |
| --------------------- | ------------------------------------------------------------------------ | ------------------------------------------------ |
| **Units on hand**     | Sum of `on_hand` over the warehouse's balances; subtitle: units reserved | How much we hold for the client (billing, space) |
| **Items in stock**    | Distinct SKUs with at least one unit                                     | Range: are we out of something?                  |
| **Storage bins used** | Active `STORAGE` bins with stock ÷ all active `STORAGE` bins (occupancy) | Space planning: above ~85 % putaway gets slow    |
| Quarantine            | Units in `QUARANTINE` bins (damaged goods waiting for a decision)        | Money stuck; listed under "Needs attention"      |

Dock, staging and quarantine bins are left out of occupancy: they are meant to empty every day.

### 7.2 Inventory accuracy

> **Accuracy = bins counted with no difference ÷ bins counted**, over closed counts of the last
> 30 days.

- A _bin counted_ is a bin with a finished COUNT task in a CLOSED count (an empty bin counted as
  empty counts too).
- A _difference_ is an approved line where counted ≠ expected.
- The subtitle shows how many units were corrected (absolute sum), only to people with
  `counts:approve`, like the variance itself in Phase 7.

This is _location accuracy_, the most common warehouse definition. Good warehouses run at 97–99.5 %;
clients often put a target in the contract. Below ~95 % pickers start finding empty bins and
orders ship short. Unit-based accuracy (units correct ÷ units counted) looks better but hides
wrong bins, so we show bins.

The demo history has 6 bins counted, 5 exact → **83.3 %**: low on purpose, so there is a story to
tell ("one bin was off by one unit; click to see which count found it").

### 7.3 Open work, inbound, outbound

| Number                         | Definition                                                 | Warning sign                       |
| ------------------------------ | ---------------------------------------------------------- | ---------------------------------- |
| Open work per type             | Tasks OPEN / IN_PROGRESS; oldest waiting; waiting over 4 h | Work ageing: not enough people     |
| ASNs by status                 | OPEN → ARRIVED → RECEIVING → RECEIVED (not yet closed)     | Trucks ARRIVED but not received    |
| Trucks expected today          | OPEN ASNs with today's expected date (warehouse calendar)  | Plan dock doors and people         |
| Units received today           | Receipt lines (not voided) created today                   | —                                  |
| Damaged units, last 7 days     | Damaged quantity on receipt lines                          | A supplier or carrier problem      |
| Orders by status               | All not SHIPPED / CANCELLED                                | PARTIALLY_ALLOCATED = short orders |
| Orders and units shipped today | Ledger SHIP rows today                                     | —                                  |
| Due today or late              | Open orders with `ship_by` ≤ today                         | Customer promise at risk           |

**Dock-to-stock time** (truck arrival → stock put away) is the classic inbound KPI. All the
timestamps exist (`arrived_at`, putaway task `completed_at`); it is left for a later phase because
a meaningful average needs more than a handful of demo ASNs.

### 7.4 Movements per day

Units per day for 14 days, by type. Only the _incoming_ leg of a MOVE or PICK is counted (a move of
5 units is two ledger rows, −5 and +5; counting both would show 10). For RECEIPT, SHIP and
ADJUSTMENT the absolute quantity is used. A quiet weekend in the chart is real information:
the demo history has one.

## Planned sections

8. **The demo scenario** traced through every table ([demo script](../demo-script.md)).
9. **At 1,000 clients:** lots/expiry, LPNs, wave picking, slotting, multi-warehouse,
   carrier/EDI integrations — and where each plugs into the current modules. For master data
   specifically: per-tenant custom fields (JSONB), UoM conversions (case = 12 EA), background
   imports for 100k-row files, and search via `pg_trgm` indexes.
