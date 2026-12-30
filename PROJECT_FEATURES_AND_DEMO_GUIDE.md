# WMS — Features and Live Demo Guide

> **Who this is for:** you, the presenter. Part A explains every feature of the application in
> plain words. Part B is a minute-by-minute script you can follow in front of a client, with the
> exact clicks, what appears on screen, and what to say.
>
> **State of the app:** Phases 0–10 are complete (everything up to and including hardening).
> Deployment to the internet (Phase 11) has not happened yet, so the demo runs on this laptop.
>
> Related documents: [TECH_STACK_DEEP_DIVE.md](TECH_STACK_DEEP_DIVE.md) (what each technology
> is), [ENTERPRISE_DATA_FLOW.md](ENTERPRISE_DATA_FLOW.md) (how a click travels through the
> system), [docs/demo-script.md](docs/demo-script.md) (the short table version of the demo).

---

## Contents

- [Part A — What the application does](#part-a--what-the-application-does)
  - [A1. The big picture in one paragraph](#a1-the-big-picture-in-one-paragraph)
  - [A2. The demo company and its data](#a2-the-demo-company-and-its-data)
  - [A3. People and roles](#a3-people-and-roles)
  - [A4. Signing in and sessions](#a4-signing-in-and-sessions)
  - [A5. Dashboard](#a5-dashboard)
  - [A6. Master data: warehouses, locations, items, partners](#a6-master-data-warehouses-locations-items-partners)
  - [A7. CSV import](#a7-csv-import)
  - [A8. QR labels and the Scan page](#a8-qr-labels-and-the-scan-page)
  - [A9. Inventory: stock, moves, adjustments, the ledger](#a9-inventory-stock-moves-adjustments-the-ledger)
  - [A10. Inbound: ASN → check-in → receive → putaway](#a10-inbound-asn--check-in--receive--putaway)
  - [A11. Tasks: the work queue](#a11-tasks-the-work-queue)
  - [A12. Outbound: order → allocate → pick → ship](#a12-outbound-order--allocate--pick--ship)
  - [A13. Cycle counts: blind count → review → approve](#a13-cycle-counts-blind-count--review--approve)
  - [A14. The operator view (`/ops`) and camera scanning](#a14-the-operator-view-ops-and-camera-scanning)
  - [A15. Members, My account and the Audit log](#a15-members-my-account-and-the-audit-log)
  - [A16. When things go wrong: error screens and the connection banner](#a16-when-things-go-wrong-error-screens-and-the-connection-banner)
  - [A17. Accessibility](#a17-accessibility)
  - [A18. Security features a client may ask about](#a18-security-features-a-client-may-ask-about)
  - [A19. Status page and health checks](#a19-status-page-and-health-checks)
  - [A20. What is not built yet (the honest roadmap)](#a20-what-is-not-built-yet-the-honest-roadmap)
- [Part B — The live demo script](#part-b--the-live-demo-script)
  - [B1. Before the meeting (checklist)](#b1-before-the-meeting-checklist)
  - [B2. Choose your demo length](#b2-choose-your-demo-length)
  - [B3. Act 1 — The manager's morning (dashboard)](#b3-act-1--the-managers-morning-dashboard)
  - [B4. Act 2 — The warehouse model (master data, labels, scan)](#b4-act-2--the-warehouse-model-master-data-labels-scan)
  - [B5. Act 3 — A truck arrives (inbound)](#b5-act-3--a-truck-arrives-inbound)
  - [B6. Act 4 — Putting it away (task)](#b6-act-4--putting-it-away-task)
  - [B7. Act 5 — A customer order (outbound)](#b7-act-5--a-customer-order-outbound)
  - [B8. Act 6 — Trusting the numbers (cycle count)](#b8-act-6--trusting-the-numbers-cycle-count)
  - [B9. Act 7 — On the floor (operator view on a phone)](#b9-act-7--on-the-floor-operator-view-on-a-phone)
  - [B10. Act 8 — Control and trust (roles, audit, resilience)](#b10-act-8--control-and-trust-roles-audit-resilience)
  - [B11. Closing: back to the dashboard](#b11-closing-back-to-the-dashboard)
  - [B12. Stock cheat sheet (what each number should be)](#b12-stock-cheat-sheet-what-each-number-should-be)
  - [B13. Questions clients ask, and good answers](#b13-questions-clients-ask-and-good-answers)
  - [B14. If something goes wrong during the demo](#b14-if-something-goes-wrong-during-the-demo)
  - [B15. Resetting between rehearsals](#b15-resetting-between-rehearsals)

---

# Part A — What the application does

## A1. The big picture in one paragraph

A **Warehouse Management System (WMS)** is the software a warehouse runs on. It knows **what
stock is where** (down to the shelf position, called a _bin_), and it **directs the work** that
changes it: receiving trucks, putting goods on shelves, picking customer orders, shipping them,
and counting shelves to make sure the numbers are right. Ours does all of this for **several
client companies at once** (each is a _tenant_ and can never see another's data), records every
stock change in a **ledger that can't be edited** (like a bank statement), and gives each person
only the buttons their **role** allows. It runs in a normal web browser on a laptop, and has a
phone-friendly **operator view** with camera scanning for people on the warehouse floor.

```
   Supplier truck                                              Customer parcel
        │                                                            ▲
        ▼                                                            │
  ┌───────────┐   ┌──────────┐   ┌──────────┐   ┌─────────┐   ┌─────────────┐
  │  INBOUND  │──▶│ PUTAWAY  │──▶│ STORAGE  │──▶│  PICK   │──▶│  SHIP       │
  │ ASN, dock │   │  task    │   │  bins    │   │  task   │   │  carrier,   │
  │  receive  │   │          │   │          │   │         │   │  tracking   │
  └───────────┘   └──────────┘   └────┬─────┘   └─────────┘   └─────────────┘
        │ damaged                      │
        ▼                              ▼
   QUARANTINE                    CYCLE COUNT  ──▶ variance approved ──▶ ADJUSTMENT

   Every arrow that moves stock writes rows in the LEDGER and updates the BALANCES.
   The DASHBOARD summarises all of it. The AUDIT LOG records who did what.
```

## A2. The demo company and its data

Everything in the demo is created by one command (`pnpm db:reset`), so every rehearsal starts
from the same place.

| Thing                 | Demo value                                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Organization (tenant) | **Acme Distribution** (code `ACME`)                                                                                                                                                              |
| Warehouse             | **MAIN** — Main Distribution Center, time zone **Asia/Kolkata**                                                                                                                                  |
| Special bins          | `DOCK-01` (inbound dock door), `QUARANTINE` (damaged goods), `STAGING` (picked goods waiting), `SHIP-01`                                                                                         |
| Storage bins          | Zone A and zone B, e.g. `A-01-02`, `A-01-03`, `A-01-04`, `B-01-01`                                                                                                                               |
| Items (SKUs)          | `SKU-100` Cordless Drill 18V (home bin A-01-02, barcode 8901234567890) · `SKU-200` Impact Driver (home A-01-03) · `SKU-300` Safety Gloves (pair) (home B-01-01)                                  |
| Supplier              | **Acme Tools Ltd** (`ACME-TOOLS`), Bengaluru                                                                                                                                                     |
| Customer              | **Bright Hardware Stores** (`CUST-1001`), Mumbai                                                                                                                                                 |
| Opening stock         | SKU-200: 40 in A-01-03, 12 in A-01-04 · SKU-300: 25 in B-01-01 · SKU-100: **0** (it arrives on the demo truck)                                                                                   |
| Inbound delivery      | **ASN-1001**: 10 × SKU-100 from Acme Tools, status Open                                                                                                                                          |
| Customer order        | **SO-5001**: 2 × SKU-100 for Bright Hardware, status Open                                                                                                                                        |
| Demo history          | 14 days of generated activity (receipts, moves, picks, shipments, a quiet weekend, two closed counts **CC-0001** and **CC-0002**) so the dashboard tells a story. References start with `HIST-`. |

The four demo users (all with the same seed password, which you set in `apps/api/.env` as
`SEED_USER_PASSWORD` and never write in a document):

| Email                       | Role         | Typical person                              |
| --------------------------- | ------------ | ------------------------------------------- |
| `admin@acme.example.com`    | **admin**    | IT / system owner                           |
| `manager@acme.example.com`  | **manager**  | Warehouse supervisor                        |
| `operator@acme.example.com` | **operator** | Forklift driver, picker, receiver           |
| `viewer@acme.example.com`   | **viewer**   | The client's own staff checking their stock |

## A3. People and roles

A **role** is a bundle of **permissions** (`inventory:adjust`, `counts:approve`, …). The browser
hides buttons a role can't use, but the real check happens in the API on every request, so even
a hand-crafted request is refused (`403 Forbidden`).

| Can the role…                                      | admin | manager | operator | viewer |
| -------------------------------------------------- | :---: | :-----: | :------: | :----: |
| See dashboard, stock, ledger, ASNs, orders, counts |  ✅   |   ✅    |    ✅    |   ✅   |
| Receive goods, put away, pick, ship, count         |  ✅   |   ✅    |    ✅    |   —    |
| Move stock between bins                            |  ✅   |   ✅    |    ✅    |   —    |
| Adjust stock (with a reason)                       |  ✅   |   ✅    |    —     |   —    |
| Create / edit ASNs and orders, allocate, release   |  ✅   |   ✅    |    —     |   —    |
| Edit master data, import CSV                       |  ✅   |   ✅    |    —     |   —    |
| Approve counts (not their own)                     |  ✅   |   ✅    |    —     |   —    |
| See expected quantities of a bin being counted     |  ✅   |   ✅    |    —     |   —    |
| Read the audit log, see the member list            |  ✅   |   ✅    |    —     |   —    |
| Run the stock reconcile check                      |  ✅   |    —    |    —     |   —    |
| Manage users                                       |  ✅   |    —    |    —     |   —    |

**Real-life example:** Ravi is an operator. He can receive the truck and pick orders, but when
he finds two drills broken on the shelf he can't write them off himself. His supervisor Meera
(manager) records the adjustment with the reason "Damaged" and a note. Both actions appear in
the ledger with their names.

## A4. Signing in and sessions

- **Where:** `/login`. Email + password. A wrong password and an unknown email give the **same**
  message ("Invalid email or password."), so nobody can find out which emails exist.
- **After sign-in:** managers, admins and viewers land on the **Dashboard** (`/`); operators land
  on the **operator view** (`/ops`).
- **Staying signed in:** the app holds a short-lived pass (15 minutes) in memory and silently
  renews it with a long-lived, browser-protected cookie (7 days). You never see this; you just
  stay signed in, even across a page reload or several tabs.
- **Signing out:** the user menu → Sign out. The cookie is revoked on the server.
- **Too many wrong passwords:** after 10 failures for one email from one network, or 30 failures
  from one network in total, sign-in is paused for 15 minutes ("Too many failed sign-in
  attempts…").

**Demo line:** _"Your staff's passwords are stored with argon2, the algorithm recommended by
OWASP. Even we can't read them."_

## A5. Dashboard

**Who:** managers, admins, viewers. **Where:** `/` (first page after sign-in).

What it shows, all for one warehouse and "today" in **that warehouse's time zone**:

| Tile / panel                  | Meaning                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| **Units on hand**             | Everything physically in the warehouse (and how many are reserved for orders)                |
| **Items in stock**            | How many different SKUs have stock                                                           |
| **Storage bins used**         | Occupancy, e.g. 3 / 6 (50 %)                                                                 |
| **Inventory accuracy**        | From counts closed in the last 30 days: e.g. 83.3 % = 5 of 6 bins were exactly right         |
| **Needs attention**           | Things to act on: stock in quarantine, counts waiting for review, late orders, stale tasks   |
| **Open work**                 | Put away / Pick / Count tasks: open, in progress, the oldest waiting, those waiting over 4 h |
| **Inbound**                   | ASNs by status, trucks expected today, units received today, damaged units in 7 days         |
| **Outbound**                  | Orders by status, shipped today, due today or late                                           |
| **Units moved, last 14 days** | A stacked bar chart: Received, Picked, Shipped, Moved, Adjusted per day                      |

Details that impress:

- **Every tile is a link** to the list behind it (accuracy → closed counts → the bin that was off).
- The chart has a **tooltip on hover or keyboard focus**, and a **Show table** button with the
  same numbers (for screen readers, colour-blind users, or copying to Excel).
- It **refreshes every 30 seconds** and after your own work; "Updated 12 s ago" shows freshness.
- **Roles reach into the numbers:** a viewer sees accuracy but not "1 unit corrected" (variance
  units need `counts:approve`).

**Real-life example:** At 8 am Meera opens the dashboard: two trucks expected today, one order
due today, 1 unit in quarantine waiting for a decision, and a count of aisle A in review. She
clicks the count and approves it before the shift starts.

## A6. Master data: warehouses, locations, items, partners

**Who:** everyone can read; managers and admins can edit. **Where:** **Master data** in the nav
(`/master-data/warehouses`, `/locations`, `/items`, `/partners`, `/labels`).

| Screen         | What you manage                                                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Warehouses** | Code, name, **time zone** (decides what "today" means on the dashboard)                                                                                       |
| **Locations**  | A tree: zone → aisle → rack → level → **bin**. Each bin has a **type**: STORAGE, RECEIVING (dock), QUARANTINE, STAGING, SHIPPING. Stock can only sit in bins. |
| **Items**      | SKU, name, description, unit (EA), **home bin** (where putaway suggests), one or more **barcodes**                                                            |
| **Partners**   | Suppliers and customers with address (used on ASNs, orders and the packing slip)                                                                              |

Every list has search, filters, **cursor paging** (fast even with millions of rows) and an
**edit dialog**. Edits use a **version check**: if two managers edit the same item at once, the
second one is told "This item was changed by someone else; reload" instead of silently
overwriting.

## A7. CSV import

**Where:** **Import CSV** button on each master-data list. **Who:** managers and admins.

1. Choose a file (examples in `docs/samples/`).
2. The app shows a **preview**: "5 to create, 2 to update, 0 unchanged", and **every problem**
   with its row and column ("Row 4, parent: location A-09 doesn't exist").
3. If there is **any** error, **nothing** is saved. Fix the file and try again.
4. Press **Import** → all rows are saved together.

**Real-life example:** a new client sends their 3,000 bin codes in Excel. You export to CSV,
import, the preview catches 12 typos, they fix them, and the warehouse is set up in minutes
instead of days of typing.

## A8. QR labels and the Scan page

- **Labels** (`/master-data/labels`): choose bins or items → a printable sheet of **QR codes**
  (`LOC:A-01-02`, `ITEM:SKU-100`). Stick them on shelves.
- **Scan** (`/scan`): type or scan any code: a bin (`loc:a-01-02`, case doesn't matter), a SKU,
  or a product barcode (`8901234567890`). It answers instantly with what it is and, for items
  and bins, **where the stock is**.
- **No scanner hardware needed:** typing works, a Bluetooth/USB scanner works (it types like a
  keyboard), and on a phone the 📷 button uses the **camera** (A14).

## A9. Inventory: stock, moves, adjustments, the ledger

**Where:** **Inventory** → **Stock** (`/inventory/stock`) and **Ledger / History**
(`/inventory/ledger`).

| Feature       | What it does                                                                                                                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stock**     | Per bin × item: **on hand**, **allocated** (reserved for orders), **available** = on hand − allocated. Filter by warehouse, bin (a zone shows all its bins), item, text.                                         |
| **Move**      | Bin → bin in one warehouse. Refused with a clear sentence if not enough is available ("Only 40 SKU-200 in A-01-03; can't remove 50").                                                                            |
| **Adjust**    | Add or remove stock with a **mandatory reason** (Initial stock, Found, Lost, Damaged, Count variance, Data correction) and an optional note. Managers only.                                                      |
| **Ledger**    | Every movement ever: date, type, bin, item, quantity ±, **running balance after**, reason, reference (ASN/order/count number), user. A move shows as two lines (out and in). It **cannot be edited or deleted**. |
| **Reconcile** | (Admin, API) Checks that for every bin × item the sum of the ledger equals the balance. It always should; the load test proves it under pressure.                                                                |

**Why the ledger matters (say this):** _"The stock figure is never typed in. It is the sum of
every movement, each with who, when and why, like a bank balance and its statement. If a number
looks wrong, you can trace it to the exact movement and person."_

**Safety nets:** a stock change sent twice because of a network glitch is applied **once**
(idempotency keys). Two people taking the last units at the same moment can't both succeed
(row locks): in the load test, 30 people tried to take the last 5 units and exactly 5 succeeded.

## A10. Inbound: ASN → check-in → receive → putaway

**Where:** **Inbound** (`/inbound`, `/inbound/:id`).

An **ASN (Advance Shipping Notice)** is the supplier telling you what's coming. Its life:

```
 OPEN ──check-in──▶ ARRIVED ──first receipt──▶ RECEIVING ──complete──▶ RECEIVED ──putaway done──▶ CLOSED
   └──cancel──▶ CANCELLED
```

| Step               | Who                 | What happens                                                                                                                                                   |
| ------------------ | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create ASN         | Manager             | Supplier, warehouse, expected date, lines (SKU × expected qty). Number generated (ASN-1002…).                                                                  |
| **Check in**       | Operator            | The truck arrives: carrier, trailer number, **dock door**. Status → Arrived.                                                                                   |
| **Receive**        | Operator            | For each scan: item, quantity, **Good** or **Damaged**. Good goes to the dock bin; Damaged goes straight to **QUARANTINE**. Each press is one ledger movement. |
| Void a line        | Receiver or manager | A mistaken receipt line is reversed (struck through, ledger reversal). Only the person who received it, or a supervisor, can void it.                          |
| **Complete**       | Manager/operator    | Preview of discrepancies (short, over, damaged) → confirm → **putaway tasks are created** automatically.                                                       |
| Discrepancy report | Anyone              | Printable: expected vs good vs damaged per line.                                                                                                               |
| Putaway            | Operator            | See A11. When all putaway tasks are done the ASN closes itself.                                                                                                |

**Real-life example:** the supplier promised 10 drills. The driver arrives at dock 1. Ravi counts
9 good boxes and 1 crushed box. He receives 9 Good and 1 Damaged. The report shows "1 damaged, 0
short" for the claim with the supplier, and the crushed drill is already in quarantine where
nobody can pick it by accident.

## A11. Tasks: the work queue

**Where:** **Tasks** (`/tasks`, `/tasks/:id`) and the operator view (`/ops`).

Three task types: **PUTAWAY**, **PICK**, **COUNT**. Statuses: Open → In progress → Done (or
Cancelled).

- **Next task** gives you the oldest suitable task and starts it: no searching.
- The task screen shows a big **"Go to A-01-02"** and asks you to **scan the bin**, then the
  **item**, then confirm. On a pick, scanning the wrong bin is refused with a beep and "Wrong
  bin: this is A-01-04, go to A-01-02". For putaway you may use a different bin, but the screen
  first asks why (bin full / damaged / blocked / other, with a note for "other"), so managers can
  spot shelves that are always full.
- **No hoarding:** one person can have at most **5** tasks in progress.
- Work in progress (scans, typed quantities) survives a page reload or a Wi-Fi drop.

## A12. Outbound: order → allocate → pick → ship

**Where:** **Outbound** (`/outbound`, `/outbound/:id`, `/outbound/:id/packing-slip`).

```
 OPEN ──allocate──▶ ALLOCATED (or PARTIALLY_ALLOCATED) ──release──▶ PICKING ──all picks done──▶ PICKED ──ship──▶ SHIPPED
```

| Step                   | Who              | What happens                                                                                                                                                                                     |
| ---------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Create order           | Manager          | Customer, ship-to, due date, lines. Number generated (SO-5002…).                                                                                                                                 |
| **Allocate stock**     | Manager          | The system **reserves** stock: home bin first, then other bins. Stock shows "allocated"; available drops. If nothing is available: "No stock is available for SO-5001 yet. Receive stock first." |
| Partial allocation     | Manager          | Not enough stock → "Partially allocated"; allocate again later or **Release as is** (ships short).                                                                                               |
| **Release to picking** | Manager          | One **pick task** per reserved bin.                                                                                                                                                              |
| **Pick**               | Operator         | Scan bin (wrong bin refused) → scan item → **Confirm pick**. Stock and its reservation move to **STAGING**.                                                                                      |
| **Ship**               | Operator/manager | Carrier + tracking number → Shipped; stock leaves staging (ledger SHIP row).                                                                                                                     |
| **Packing slip**       | Anyone           | Printable: ship-to address, ordered vs shipped quantities.                                                                                                                                       |

**Real-life example:** Bright Hardware orders 2 drills. Meera allocates (the system reserves 2
from A-01-02, so nobody else can promise them), releases to picking, Ravi gets the pick on his
phone, scans the shelf and the drill, and the order is packed and shipped with a BlueDart
tracking number the customer can follow.

## A13. Cycle counts: blind count → review → approve

**Where:** **Counts** (`/counts`, `/counts/:id`); start one from Stock with the **Count** action.

```
 COUNTING (count tasks open) ──all counted──▶ REVIEW ──approve──▶ CLOSED (variances become adjustments)
                                               └──recount a bin──▶ back to COUNTING for that bin
```

- **Blind:** the counter is **never shown the expected quantity**, anywhere. Since Phase 10 a
  counter can't even see the bin's stock on the Stock or Ledger pages while the count is open
  (a loophole the security review found and we closed).
- **Review:** the manager sees expected vs counted vs difference per bin.
- **Approve:** differences become **Count variance** adjustments in the ledger.
- **Four-eyes rule:** you can't approve a count you counted yourself ("You counted A-01-03, so
  another manager must approve this count").
- **Stale check:** if stock moved in a counted bin after counting, approval is refused; recount.
- **Recount:** tick a bin → attempt 2; attempt 1 is kept under "Earlier attempts".

**Real-life example:** the system says 7 drills in A-01-02. Ravi counts 6 without knowing the
expected number. Meera sees −1, checks nothing is in transit, approves; the ledger now has a −1
"Count variance CC-0003" row, and accuracy on the dashboard drops accordingly.

## A14. The operator view (`/ops`) and camera scanning

**Who:** operators land here automatically; managers have an "Operator view" link.

- A **phone-first** screen: one big **Next task** button (or **Continue** for your task in
  progress) and chips **Put away / Pick / Count** with how many are waiting.
- The **same** putaway, pick and count screens as the desktop, with thumb-sized buttons.
- **Camera scanning:** the 📷 in any scan field reads **QR labels** with the phone camera (uses the
  browser's built-in barcode reader when available, otherwise a small QR library loaded only
  when needed). A **beep** confirms; a wrong label gives a low double beep and vibration.
- The **soft keyboard stays hidden** while scanning (toggle to type), and the **screen stays
  awake** during a task.
- **Connection drops:** what you scanned or typed is kept; a confirmation made offline shows
  "Waiting for connection…" and is sent **once** when Wi-Fi returns.
- **Add to Home Screen** opens straight into `/ops` like an app.

Camera needs HTTPS or `localhost`: on this laptop it works now; on a phone it works after
deployment with HTTPS (Phase 11).

## A15. Members, My account and the Audit log

- **My account** (`/account`, click your name in the header): who you are, your organization,
  role, and the list of your permissions.
- **Members** (`/members`, `users:read`): everyone in the organization with their role.
- **Audit log** (`/audit`, `audit:read`, managers and admins): a read-only record of important
  events: sign-ins (succeeded and failed), ASN, order and count status changes, master-data edits,
  adjustments. Filter by **area**, **from/to dates** and **person**; page through with Newer /
  Older. The person filter keeps only an id in the page address, never a name.

**Difference between the ledger and the audit log:** the ledger records **stock movements**; the
audit log records **who did what** in the system, including things that don't move stock.

## A16. When things go wrong: error screens and the connection banner

Added in Phase 10 so a hiccup never looks like a crash:

| Situation                                         | What the user sees                                                                                                                                                               |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The server is briefly busy (timeout, deadlock)    | "The server is busy" panel with **Try again**; the app also retries automatically after the time the server asks for                                                             |
| The API can't be reached (Wi-Fi, server down)     | A yellow **connection banner**: "Can't reach the WMS server. Retrying automatically…" with **Check now**. When the server is back, the banner disappears and the page refreshes. |
| No permission                                     | "No access" (no Try again, because retrying won't help)                                                                                                                          |
| Something unexpected                              | "Something went wrong on the server" + a **reference id** with a **Copy** button. Support finds the exact log line with it.                                                      |
| A page crashes in the browser                     | "Something went wrong" page with Reload / Back to start; the crash is reported to the server logs automatically                                                                  |
| A new version was deployed while the tab was open | "A new version is available" + **Reload**                                                                                                                                        |
| Unknown address                                   | A "Page not found" page                                                                                                                                                          |

## A17. Accessibility

- Every page has one main heading, and the **browser tab title** follows it ("Stock · WMS").
- After you navigate, **keyboard focus moves to the new heading**, so screen-reader users hear
  where they are.
- Press **Tab** once on any page → **"Skip to main content"**.
- Text colours meet **WCAG AA contrast** (checked automatically by the axe tests on every page).
- The chart has a table view; badges and errors never rely on colour alone.
- The whole sign-in → navigation flow works with the keyboard only (tested).

## A18. Security features a client may ask about

| Question                             | Answer                                                                                                                                                                                                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can another client see our data?     | No. Every query is filtered by your organization id, which comes from your signed sign-in token, never from the page. A test tries every endpoint with another tenant's ids and always gets "not found". Phase 10b adds database-level Row-Level Security as a second wall. |
| How are passwords stored?            | Hashed with **argon2id**; never stored or logged in plain text.                                                                                                                                                                                                             |
| What if someone steals a session?    | Access passes expire in 15 minutes; the renewal cookie can't be read by scripts, is sent only to the sign-in endpoints, and is rotated on every use; reuse of an old one ends the whole session.                                                                            |
| Brute-force attacks?                 | Failed sign-ins are rate-limited per account and per network; password checks are capped so a flood gets "busy, try again" instead of slowing everyone down.                                                                                                                |
| Can a user exceed their role?        | No: every API route checks permissions on the server, and a test fails the build if a route without a check is added.                                                                                                                                                       |
| Is there an audit trail?             | Yes: the stock ledger (immutable) and the audit log (who did what).                                                                                                                                                                                                         |
| Browser attacks (XSS, clickjacking)? | A strict Content Security Policy allows only our own scripts; the app can't be framed by other sites.                                                                                                                                                                       |
| Dependencies?                        | Automatic checks for leaked secrets, licences and known vulnerabilities on every change.                                                                                                                                                                                    |

## A19. Status page and health checks

- **`/status`** (no sign-in): shows whether the web app can reach the API and the API can reach
  the database, with versions. Useful before a demo.
- **`/health/live`** and **`/health/ready`** on the API: used by hosting platforms to restart or
  route around an unhealthy server.

## A20. What is not built yet (the honest roadmap)

Say "on the roadmap" for: deployment with HTTPS (Phase 11), Row-Level Security (Phase 10b),
SSO / MFA, user invitations and password reset emails, ASN/order import by CSV or EDI, several
trucks per ASN, lots / expiry dates, pallet ids (LPNs), backorders and several shipments per
order, waves, carrier label printing, scheduled / ABC counts, offline mode, a native app,
product-barcode camera reading on iPhone, multi-language.

---

# Part B — The live demo script

## B1. Before the meeting (checklist)

**The day before**

- [ ] `pnpm db:reset` (wipes **your dev database** and reseeds the demo; never run against
      anything else).
- [ ] `pnpm dev`, open http://localhost:5173 and do one full rehearsal of the length you chose.
- [ ] `pnpm db:reset` again so the demo starts clean.
- [ ] Print a QR label sheet (Labels page: bins A-01-02, A-01-04, item SKU-100) for the camera part.

**30 minutes before**

- [ ] Start PostgreSQL (port 5435) and `pnpm dev`. Open http://localhost:5173/status: all green.
- [ ] Open **three browser windows** (use normal + private/incognito windows, or different
      browser profiles, so each can be signed in as a different person):
  - Window 1: **manager@** on the Dashboard.
  - Window 2: **operator@** on `/ops`, sized like a phone (browser DevTools → device toolbar), or a
    real phone once deployed.
  - Window 3: kept for **viewer@** (sign in when you reach the roles part).
- [ ] Zoom the browser to 110–125 % so the client can read it on a projector.
- [ ] Silence notifications. Close unrelated tabs.

**Golden rule:** follow the order below. ASN-1001 can be received only once per reset; if you
skip around, use the cheat sheet in B12 to know what the numbers should be.

## B2. Choose your demo length

| Length        | Acts to show                                                    |
| ------------- | --------------------------------------------------------------- |
| **15 min**    | Act 1 (2 min) → Act 3 (4) → Act 4 (2) → Act 5 (5) → Closing (2) |
| **30 min**    | Acts 1, 3, 4, 5, 6, 8 and Closing                               |
| **45–60 min** | Everything, including Act 2 (master data) and Act 7 (phone)     |

## B3. Act 1 — The manager's morning (dashboard)

**Window 1, manager@. Time: 3 minutes.**

| #   | Click / action                                              | What appears                                                                                                                      | What to say                                                                                                        |
| --- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 1.1 | Sign in as `manager@acme.example.com`                       | The **Dashboard** opens: "Main Distribution Center · <today> · times in Asia/Kolkata"                                             | "This is the first thing a supervisor sees every morning."                                                         |
| 1.2 | Point at the tiles                                          | **77 units on hand**, 2 items, **3 / 6 storage bins**, **accuracy 83.3 %** ("5 of 6 bins exact, last 30 days · 1 unit corrected") | "Stock, space and how trustworthy the numbers are, at a glance."                                                   |
| 1.3 | Hover a bar in **Units moved, last 14 days** (or Tab to it) | Tooltip: Received / Picked / Shipped / Moved per day; the weekend is empty                                                        | "Two weeks of activity. This history is generated demo data; everything we do today is real and will appear here." |
| 1.4 | Press **Show table**                                        | The same numbers as a table                                                                                                       | "Accessible, and you can copy it to Excel."                                                                        |
| 1.5 | Click **Inventory accuracy**                                | Closed counts CC-0001, CC-0002 → open one → the bin that was off by one                                                           | "Every number can be clicked down to the movement behind it."                                                      |
| 1.6 | Back to Dashboard → **Open work** → Count                   | The task list filtered to counts                                                                                                  | "From summary to the actual work in one click."                                                                    |

Keep this window on the Dashboard during the next acts; it refreshes every 30 seconds.

## B4. Act 2 — The warehouse model (master data, labels, scan)

**Window 1, manager@. Time: 6 minutes. Optional.**

| #    | Click / action                                                                   | What appears                                                                      | What to say                                                    |
| ---- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 2.1  | **Master data → Locations**                                                      | Warehouse MAIN, zones A/B, aisles, bins, DOCK-01, QUARANTINE, STAGING, with paths | "This is the digital twin of your building."                   |
| 2.2  | **Import CSV** → `docs/samples/locations-with-errors.csv`                        | Preview with every error listed by row; **nothing is saved**                      | "Bad data never gets in half-way."                             |
| 2.3  | Import `docs/samples/locations-zone-c.csv` → "5 to create" → **Import**          | Zone C appears in the list                                                        | "Onboarding a new warehouse from a spreadsheet takes minutes." |
| 2.4  | **Labels** → select bins → print                                                 | A sheet of QR codes                                                               | "Stick these on shelves; any phone becomes a scanner."         |
| 2.5  | **Scan** page → type `loc:c-01-02`, then `8901234567890`                         | The bin; then SKU-100 Cordless Drill with where it's stocked                      | "Instant lookup by bin, SKU or product barcode."               |
| 2.6  | **Inventory → Stock**                                                            | On hand / allocated / available per bin                                           | "Live balances."                                               |
| 2.7  | **Move** 50 × SKU-200 from A-01-03 to A-01-02                                    | Refused: "Only 40 SKU-200 in A-01-03; can't remove 50."                           | "The system protects the numbers and says why in plain words." |
| 2.8  | Move **5** instead                                                               | A-01-03 = 35, A-01-02 = 5 (of SKU-200)                                            | —                                                              |
| 2.9  | **Adjust** A-01-02 SKU-200 by −2, reason **Damaged**, note "Dropped by forklift" | A-01-02 = 3                                                                       | "Every correction needs a reason."                             |
| 2.10 | **Inventory → Ledger**                                                           | The move (2 lines) and the adjustment with running balances, reason, user         | "A statement that can't be edited: who, when, why."            |

> If you do Act 2, the SKU-200 numbers change but the SKU-100 story in Acts 3–6 is unaffected.

## B5. Act 3 — A truck arrives (inbound)

**Time: 5 minutes.** The story: _"Acme Tools told us 10 cordless drills are coming today."_

| #   | Window / who | Click / action                                                                                         | What appears                                                                       | What to say                                                                        |
| --- | ------------ | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 3.1 | 1 manager    | **Inbound** → **ASN-1001**                                                                             | Acme Tools Ltd, 10 × SKU-100 Cordless Drill 18V, status **Open**                   | "The supplier's advance notice. You can also create one with **New ASN**."         |
| 3.2 | 2 operator   | Inbound → ASN-1001 → **Check in**: carrier **BlueDart**, trailer **TR-88**, dock **DOCK-01** → Confirm | Status **Arrived**; timeline entry                                                 | "The truck is at dock 1."                                                          |
| 3.3 | 2 operator   | Receive panel: item SKU-100 (pre-filled), quantity **9**, **Good** → **Receive**                       | Toast "Received 9 × SKU-100 GOOD → DOCK-01"; line shows 9 / 10                     | "Nine good boxes are counted at the dock."                                         |
| 3.4 | 2 operator   | Quantity **1**, **Damaged** → **Receive**                                                              | Line shows the damaged unit; it went to **QUARANTINE**                             | "The crushed box goes straight to quarantine, where nobody can ship it."           |
| 3.5 | (optional)   | Receive 3 by mistake, then **Void** that line                                                          | The line is struck through; stock reversed                                         | "Mistakes are reversed, not deleted. Only the receiver or a supervisor can do it." |
| 3.6 | 1 manager    | **Complete receiving**                                                                                 | Preview: **1 damaged, no shortage** → Confirm → Received, "1 putaway task created" | "The system creates the follow-up work itself."                                    |
| 3.7 | 1 manager    | **Report** → Print                                                                                     | Discrepancy report: expected 10, good 9, damaged 1                                 | "Ready for the claim with the supplier."                                           |

Optional tip before 3.6: open **SO-5001** and press **Allocate stock** → "No stock is available
for SO-5001 yet. Receive stock first…" → _"Stock at the dock can't be promised to customers until
it's on a shelf."_

## B6. Act 4 — Putting it away (task)

**Window 2, operator@. Time: 2 minutes.**

| #   | Click / action                                                                         | What appears                                                                                                                 | What to say                                                                      |
| --- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 4.1 | **Tasks** (or `/ops` **Next task**) → "Put away 9 × SKU-100 DOCK-01 → A-01-02" → Start | Big "Go to A-01-02"                                                                                                          | "The system suggests the item's home bin."                                       |
| 4.2 | Scan/type **A-01-04**                                                                  | A reason is required for using another bin (bin full / damaged / blocked / other); change the scan back to continue normally | "If you deviate, it asks why; that's how you find shelves that are always full." |
| 4.3 | Scan **A-01-02** → **Confirm**                                                         | Done; DOCK-01 = 0, A-01-02 = 9                                                                                               | —                                                                                |
| 4.4 | 1 manager: ASN-1001                                                                    | Status **Closed** automatically                                                                                              | "All work done, the delivery closes itself."                                     |
| 4.5 | 1 manager: **Inventory → Ledger**                                                      | 2 RECEIPT + 2 MOVE rows, reference ASN-1001                                                                                  | "The truck's whole story, line by line."                                         |

## B7. Act 5 — A customer order (outbound)

**Time: 5 minutes.** The story: _"Bright Hardware ordered 2 drills."_

| #    | Window / who | Click / action                                                                              | What appears                                                         | What to say                                                                          |
| ---- | ------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 5.1  | 1 manager    | **Outbound** → **SO-5001**                                                                  | Bright Hardware Stores, 2 × SKU-100, Open                            | —                                                                                    |
| 5.2  | 1 manager    | **Allocate stock**                                                                          | **Allocated**; Reservations table: 2 from A-01-02                    | "Two drills are now promised; nobody else can sell them."                            |
| 5.3  | 1 manager    | **Inventory → Stock**                                                                       | A-01-02: on hand 9, allocated 2, **available 7**                     | —                                                                                    |
| 5.4  | 1 manager    | SO-5001 → **Release to picking**                                                            | "1 pick task created"; status **Picking**                            | —                                                                                    |
| 5.5  | 2 operator   | **Next task**                                                                               | "Pick 2 × SKU-100", go to A-01-02                                    | —                                                                                    |
| 5.6  | 2 operator   | Scan **A-01-04**                                                                            | "Wrong bin: this is A-01-04, go to A-01-02" (beep); press **Change** | "Wrong shelf is refused on the spot. That's where most shipping mistakes come from." |
| 5.7  | 2 operator   | Scan **A-01-02**, then **SKU-100** → **Confirm pick**                                       | "Picked"; order **Picked**; A-01-02 = 7, STAGING = 2                 | —                                                                                    |
| 5.8  | 1 or 2       | SO-5001 → **Ship**: carrier **BlueDart**, tracking **BD123456789IN** → **Confirm shipment** | Status **Shipped**; shipment box                                     | —                                                                                    |
| 5.9  | 1            | **Packing slip** → Print                                                                    | Ship-to address, ordered 2 / shipped 2, tracking                     | "Goes in the box."                                                                   |
| 5.10 | 1            | **Ledger** filtered by SO-5001                                                              | 2 PICK rows + 1 SHIP row                                             | "The order's whole trail."                                                           |

Optional: **New order** for 45 × SKU-200 → allocation splits **40 from the home bin A-01-03 + 5
from A-01-04** (two pick tasks). _"It fills from the home bin first, then the next bin."_
(If you did Act 2, the numbers differ: the split follows what's available.)

## B8. Act 6 — Trusting the numbers (cycle count)

**Time: 4 minutes.**

| #   | Window / who | Click / action                                        | What appears                                                  | What to say                                                                      |
| --- | ------------ | ----------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 6.1 | 1 manager    | **Inventory → Stock** → **Count** on A-01-02 → create | Count **CC-0003** (CC-0001/0002 are history), status Counting | "Counting a few shelves every day beats closing the warehouse for a stock-take." |
| 6.2 | 2 operator   | **Next task** → "Count bin A-01-02"                   | Scan bin, scan SKU-100, **no expected quantity anywhere**     | "It's a blind count: the counter can't just confirm what the system says."       |
| 6.3 | 2 operator   | Quantity **6** → **Submit**                           | Done                                                          | "Ravi found 6, not 7."                                                           |
| 6.4 | 1 manager    | Counts → CC-0003                                      | **In review**: expected 7, counted 6, difference **−1**       | —                                                                                |
| 6.5 | 1 manager    | **Approve**                                           | **Closed**; Ledger: "Count variance CC-0003" −1; A-01-02 = 6  | "The correction is recorded, with who counted and who approved."                 |

To show the **four-eyes rule**: count another bin as manager@ and press Approve → "You counted
A-01-03, so another manager must approve this count."

## B9. Act 7 — On the floor (operator view on a phone)

**Window 2 in phone size (or a phone after deployment). Time: 4 minutes. Optional.**

| #   | Click / action                                                                                      | What appears                                       | What to say                                                        |
| --- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------ |
| 7.1 | `/ops` home                                                                                         | One big **Next task**, chips with waiting counts   | "One button instead of menus. New staff learn it in minutes."      |
| 7.2 | (Create a quick task first, e.g. a count on A-01-04, or a new order and release it) → **Next task** | Big "Go to …" screen                               | —                                                                  |
| 7.3 | Press 📷 in "Scan bin", hold the printed **QR label** in front of the laptop camera                 | Beep; bin filled in. Wrong label → low double beep | "Any phone is a scanner. No hardware to buy."                      |
| 7.4 | Turn Wi-Fi off, scan/type, reload the page                                                          | The entered work is still there                    | —                                                                  |
| 7.5 | Press Confirm while offline                                                                         | "Waiting for connection…"                          | —                                                                  |
| 7.6 | Wi-Fi on                                                                                            | Sent **once**; next task offered                   | "No lost work and no double posting, even on bad warehouse Wi-Fi." |

## B10. Act 8 — Control and trust (roles, audit, resilience)

**Time: 4 minutes.**

| #   | Click / action                                                           | What appears                                                                                          | What to say                                                   |
| --- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 8.1 | Window 3: sign in as **viewer@**                                         | Dashboard, Stock, Ledger visible; no Move/Adjust/Receive buttons; accuracy without "1 unit corrected" | "Give your own customers read-only access to their stock."    |
| 8.2 | Window 1 manager: **Audit log**                                          | Today's sign-ins (including failed ones), ASN, order and count events                                 | "Who did what, when. Read-only."                              |
| 8.3 | Filter area **Sign-in**                                                  | Only sign-in events                                                                                   | —                                                             |
| 8.4 | (Optional, careful) Stop the API (Ctrl+C in its terminal) while on Stock | Yellow banner "Can't reach the WMS server. Retrying automatically…"                                   | "If the network drops, people are told, and nothing is lost." |
| 8.5 | Start the API again (`pnpm dev`)                                         | Banner disappears, data refreshes                                                                     | —                                                             |

## B11. Closing: back to the dashboard

Window 1 → **Dashboard** → **Refresh**:

- Today's bars now show **Received**, **Moved**, **Picked**, **Shipped** and **Adjusted**.
- **Quarantine 1** under Needs attention (the damaged drill).
- Accuracy now includes the new count (7 bins counted, 5 exact).

Closing line: _"Everything you saw is one system: the truck, the shelf, the order, the count and
this summary are the same data, traced to every movement and every person, protected by role,
and safe on unreliable Wi-Fi. What would you like to see with your own data?"_

## B12. Stock cheat sheet (what each number should be)

SKU-100 Cordless Drill, following Acts 3–6 in order:

| After step              | DOCK-01 | QUARANTINE | A-01-02 on hand (allocated) | STAGING | Shipped |
| ----------------------- | :-----: | :--------: | :-------------------------: | :-----: | :-----: |
| Start (after reset)     |    0    |     0      |              0              |    0    |    0    |
| 3.3 Receive 9 Good      |    9    |     0      |              0              |    0    |    0    |
| 3.4 Receive 1 Damaged   |    9    |     1      |              0              |    0    |    0    |
| 4.3 Putaway             |    0    |     1      |              9              |    0    |    0    |
| 5.2 Allocate            |    0    |     1      |            9 (2)            |    0    |    0    |
| 5.7 Pick                |    0    |     1      |            7 (0)            |  2 (2)  |    0    |
| 5.8 Ship                |    0    |     1      |              7              |    0    |    2    |
| 6.5 Count approved (−1) |    0    |     1      |            **6**            |    0    |    2    |

Dashboard "Units on hand": 77 at the start → 87 after receiving → 85 after shipping → 84 after
the count (plus or minus any SKU-200 changes from Act 2).

## B13. Questions clients ask, and good answers

| Question                                     | Answer                                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| "Do we need special scanners?"               | No. Phones with the camera, any USB/Bluetooth scanner, or typing all work. Rugged Android scanners work too, with the same web app.              |
| "What if the Wi-Fi is bad?"                  | Work in progress is kept, confirmations wait and are sent once. A banner tells the user. Full offline mode is on the roadmap.                    |
| "Can we import our data?"                    | Locations, items and partners by CSV today, with a full error preview. ASN/order import and EDI are on the roadmap.                              |
| "Can our customers see their stock?"         | Yes, with the viewer role: read-only, only their organization.                                                                                   |
| "How do you prevent picking mistakes?"       | Bin and item must be scanned; the wrong bin is refused.                                                                                          |
| "How do we know the stock is right?"         | Every number is the sum of a ledger nobody can edit; blind cycle counts with four-eyes approval; an accuracy KPI.                                |
| "Can two people take the same stock?"        | No. Reservations and stock changes lock the rows; we tested 30 simultaneous takers of the last 5 units: exactly 5 succeeded.                     |
| "How many users / warehouses can it handle?" | One small server handled 400+ requests per second in our test, far above a typical warehouse. It's built to scale out (see handbook chapter 11). |
| "Is our data separate from other clients?"   | Yes: every query is scoped to your organization from your signed token, tested on every endpoint. Database-level Row-Level Security is next.     |
| "Where is it hosted?"                        | Today on this laptop; next phase deploys to cloud hosting with HTTPS (Netlify, Render, Neon Postgres).                                           |
| "Can it integrate with our ERP?"             | It has a documented REST API with stable error codes; integrations are a roadmap item.                                                           |

## B14. If something goes wrong during the demo

| Problem                                                 | Fix                                                                                                            |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Sign-in says "Too many failed sign-in attempts"         | Wait or restart the API (`Ctrl+C`, `pnpm dev`): the counters reset.                                            |
| A number doesn't match the cheat sheet                  | You probably did a step twice or skipped one. Say "let me show you the ledger", which explains any number.     |
| ASN-1001 is already received                            | The database wasn't reset. Create a new ASN with **New ASN** (10 × SKU-100) and continue.                      |
| "Can't reach the WMS server" banner                     | The API stopped. Check the `pnpm dev` terminal; restart it. The banner clears by itself.                       |
| A page shows "Something went wrong" with a reference id | Copy the id, continue the demo, look it up in the API terminal afterwards.                                     |
| Camera doesn't start                                    | It needs `localhost` or HTTPS and camera permission; type the code instead ("any scanner works the same way"). |
| Everything is slow                                      | Close other apps; the first request after starting can be slower.                                              |

## B15. Resetting between rehearsals

```powershell
pnpm db:reset
```

This **deletes all data in your development database** and seeds the demo again (it refuses to
run in production or on a database whose name doesn't end in `_dev`, `_test` or `_local`). Add
`--no-history` for an empty dashboard chart. Then sign in again in every window.
