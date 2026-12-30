# Demo script (outline)

> Finalised in Phase 12. The data below is created by `pnpm db:seed` (extended each phase) and
> can be reset with `pnpm db:reset` between rehearsals.

**Tenant:** Acme Distribution · **Warehouse:** Main DC · **Users:** admin@, manager@, operator@, viewer@acme.example.com (password: `SEED_USER_PASSWORD`)

### Opening: the dashboard (Phase 9, works today)

Sign in as **manager@** → you land on the **Dashboard**. The seed generates **14 days of demo
history** (receipts, moves, picks, shipments, a quiet weekend, two closed counts CC-0001 and
CC-0002) so the page has a story. Say it plainly if asked: _"this history is generated demo
data; everything you do today is real and appears here."_ (`pnpm db:reset --no-history` gives
an empty chart.)

| #   | Step                                                                                                  | What the client sees                           |
| --- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| D1  | Tiles: **77 units on hand**, 2 items, **3 / 6 storage bins**, **accuracy 83.3 %** (5 of 6 bins exact) | The warehouse's health in one look             |
| D2  | Hover a bar in **Units moved, last 14 days** (or Tab to it); **Show table**                           | Per-day numbers by type; quiet weekend visible |
| D3  | Click **Inventory accuracy** → closed counts → CC-0001 → the bin that was off by one                  | Every number is clickable down to the ledger   |
| D4  | **Open work** → Count → the task list filtered to counts                                              | From summary to the work itself                |
| D5  | Sign in as **viewer@**: same dashboard, accuracy **without** "1 unit corrected"                       | Roles reach into the numbers too               |

Keep the dashboard open in a second tab during the main flow: it refreshes every 30 s (or press
**Refresh**), so receiving the truck (9 good + 1 damaged) moves "Units on hand" to 87 and adds a Received bar
for today.

### Opening: the warehouse model (Phase 3, works today)

| #   | Step                                                                                                 | Who     | What the client sees     |
| --- | ---------------------------------------------------------------------------------------------------- | ------- | ------------------------ |
| 0a  | **Master data → Locations**: warehouse `MAIN`, zones A/B, aisles, bins, DOCK-01, QUARANTINE, STAGING | Manager | Location list with paths |
| 0b  | **Import CSV** `docs/samples/locations-with-errors.csv` → every problem listed, nothing saved        | Manager | Preview with errors      |
| 0c  | Import `docs/samples/locations-zone-c.csv` → "5 to create" → Import                                  | Manager | New zone C in the list   |
| 0d  | **Labels** → print QR sheet; scan one with a phone → `LOC:A-01-02`                                   | Manager | Printable labels         |
| 0e  | **Scan** page: type `loc:c-01-02`, then barcode `8901234567890` → SKU-100                            | Any     | Instant lookup           |
| 0f  | Sign in as viewer: same screens, no edit buttons                                                     | Viewer  | Roles in action          |

Reset between rehearsals with `pnpm db:reset` (removes zone C again).

### Opening: stock you can trust (Phase 4, works today)

The seed posts opening stock: SKU-200 → 40 in A-01-03 and 12 in A-01-04; SKU-300 → 25 in
B-01-01. SKU-100 starts at 0, so the "Stock afterwards" column of the main flow is unaffected.

| #   | Step                                                                                    | Who     | What the client sees                       |
| --- | --------------------------------------------------------------------------------------- | ------- | ------------------------------------------ |
| 0g  | **Inventory → Stock**: on hand / allocated / available per bin                          | Manager | Live balances, filter by warehouse or item |
| 0h  | **Move** 50 × SKU-200 A-01-03 → A-01-02                                                 | Manager | Refused: "Only 40 SKU-200 in A-01-03…"     |
| 0i  | Move 5 instead                                                                          | Manager | A-01-03 = 35, A-01-02 = 5                  |
| 0j  | **Adjust** A-01-02 out 2, reason Damaged, with a note                                   | Manager | A-01-02 = 3                                |
| 0k  | **Inventory → History**: every entry with running balance, reason, user; move = 2 lines | Manager | An audit trail that cannot be edited       |
| 0l  | **Scan** `SKU-200` → stock panel lists its bins                                         | Any     | Stock at a glance from the scanner         |
| 0m  | Sign in as viewer: History visible, no Move/Adjust                                      | Viewer  | Roles in action                            |

`pnpm db:reset` restores the opening stock.

### Main flow (Phases 5–7) — rows 1–12 work today

| #   | Step                                                                                                                                   | Who      | What the client sees                     | Stock afterwards         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------- | ------------------------ |
| 1   | **Inbound**: ASN-1001 from Acme Tools, 10 × SKU-100 Cordless Drill, status Open (seeded; "New ASN" shows the form)                     | Manager  | ASN list / detail                        | —                        |
| 2   | **Check in**: carrier BlueDart, trailer **TR-88**, dock **DOCK-01** → Arrived                                                          | Operator | Check-in dialog, timeline                | —                        |
| 3   | Receive panel: item SKU-100 (pre-filled), qty **9**, Good → Receiving                                                                  | Operator | Line shows 9 / 10                        | DOCK-01 = 9              |
| 4   | Receive **1**, condition **Damaged** → goes to `QUARANTINE`; optional: receive a wrong qty and **Void** it                             | Operator | Damaged flag, voided line struck through | QUARANTINE = 1           |
| 5   | **Complete receiving** → preview (1 damaged, no variance) → Received, "1 putaway task created"; **Report** → Print                     | Manager  | Discrepancy dialog and printable report  | —                        |
| 6   | **Tasks** → "Put away 9 × SKU-100 DOCK-01 → A-01-02" → Start; scan `A-01-04` to show "Why not A-01-02?", then scan `A-01-02` → Confirm | Operator | Task screen with big "Go to" bin         | DOCK-01 = 0, A-01-02 = 9 |
| 7   | ASN is **Closed** automatically; **Inventory → Ledger** shows 2 RECEIPT + 2 MOVE rows with reference ASN-1001                          | Manager  | Ledger view                              | —                        |

Deferred from Phase 5 (say "on the roadmap" if asked): ASN CSV/EDI import, several trucks per
ASN, partial putaway, lots/expiry, pallet ids (LPNs), receiving labels. Operator steps (2–4, 6,
9, 11) can be shown in the **operator view** — see "On the floor" below.

Rows 8–10 work today (Phase 6). Tip: before row 7, open **SO-5001** and press **Allocate
stock**: "No stock is available…" shows that dock stock can't be promised until it is put away.

| #   | Step                                                                                                                                                                                                               | Who      | What the client sees                                            | Stock afterwards                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------------------------------- | ----------------------------------- |
| 8   | **Outbound** → SO-5001 (Bright Hardware, 2 × SKU-100, seeded) → **Allocate stock** → Allocated, reservation from A-01-02; **Inventory → Stock** shows allocated 2                                                  | Manager  | Order timeline, Reservations table, Stock "available 7"         | A-01-02 on hand 9, allocated 2      |
| 8b  | **Release to picking** → "1 pick task created"                                                                                                                                                                     | Manager  | Order is Picking, task link                                     | —                                   |
| 9   | **Tasks → Next task** → "Pick 2 × SKU-100, go to A-01-02". Scan `A-01-04` → "Wrong bin". Scan `A-01-02`, then `SKU-100` → **Confirm pick**; order becomes **Picked**                                               | Operator | Pick screen, wrong-bin rejection, "Picked and in staging"       | A-01-02 = 7, STAGING = 2 (reserved) |
| 10  | Order → **Ship**: carrier BlueDart, tracking `BD123456789IN` → Shipped; **Packing slip** → Print                                                                                                                   | Operator | Shipment box, printable slip (ship-to address, ordered/shipped) | STAGING = 0                         |
| 10b | **Inventory → Ledger**: 2 PICK rows + 1 SHIP row with reference SO-5001                                                                                                                                            | Manager  | The order's whole trail                                         | —                                   |
| 11  | **Inventory → Stock** → **Count** on A-01-02 → New count CC-0003 (manager; CC-0001/0002 are the demo history). Operator: **Tasks → Next task** → "Count bin A-01-02": scan bin, scan `SKU-100`, qty **6** → Submit | Operator | Blind count screen: no expected quantity shown anywhere         | —                                   |
| 12  | Count is **In review**: expected 7, counted 6, difference −1 → **Approve**; **Ledger** shows "Count variance CC-0003" −1                                                                                           | Manager  | Review page, then Closed                                        | **A-01-02 = 6**                     |
| 13  | **Dashboard**: today's bars (received, moved, picked, shipped, adjusted); accuracy now 7 bins, 5 exact; quarantine 1 under "Needs attention"                                                                       | Manager  | Dashboard                                                       | **QUARANTINE = 1**                  |

Rows 11–12 tip: the manager who approves must not be the one who counted. Count as
**operator@**, approve as **manager@**; to show the rule, count a second bin as manager and press
Approve: "You counted A-01-03, so another manager must approve this count." Optional count
extras (Phase 7): tick a bin → **Recount** (attempt 2, attempt 1 kept under "Earlier attempts");
move stock into a counted bin before approving → refused as **stale**, recount it. Deferred
(say "on the roadmap"): scheduled / ABC counts, auto-approve tolerances, a count from a short
pick.

Optional outbound extras (Phase 6): **New order** for 45 × SKU-200 → allocation splits 40 from
the home bin A-01-03 + 5 from A-01-04 (two pick tasks). An order bigger than the stock →
"Partially allocated", then "Release as is" ships short and the packing slip shows the short
quantity. Deferred (say "on the roadmap"): backorders, several shipments per order, short picks,
cancel after picking, waves, carrier labels, order CSV import, pack stations.

### On the floor: the operator view (Phase 8, works today)

Sign in as **operator@** → you land on `/ops` (managers: "Operator view" in the nav). On the
laptop, open the browser's device toolbar (phone size) for the right look.

| #   | Step                                                                                                             | What the client sees                               |
| --- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| F1  | Home: big **Next task**, chips Put away / Pick / Count with how many are waiting                                 | One button instead of a menu                       |
| F2  | **Next task** → pick (or count) screen with big "Go to A-01-02"                                                  | Same screen as the desktop, thumb-sized            |
| F3  | Press the 📷 in "Scan bin": hold a printed **QR label** (Labels page) in front of the laptop webcam              | Beep, bin filled in; wrong label → low double beep |
| F4  | Confirm → **Next task** on the done screen                                                                       | Work the queue without going back                  |
| F5  | Turn Wi-Fi off mid-count, add items, reload: the list is still there; Confirm → "Waiting…"; Wi-Fi on → sent once | No lost work, no double posting                    |

Camera needs HTTPS or localhost: on the laptop (`localhost:5173`) it works today; on a phone it
works once the app is deployed with HTTPS (Phase 11). Without a camera, typing or a Bluetooth
scanner works the same way. Say "on the roadmap" for: offline mode, native app, product-barcode
reading on iPhone.

**Talking points:** every number on screen can be traced to ledger rows; wrong-bin scans are
rejected; double-tapping "Confirm" never posts stock twice; roles limit who can approve.

**Before the demo:** open `/health/ready` on the hosted API 5 minutes early (free tier wakes
from sleep), run `pnpm db:reset`, log in on laptop + phone.
