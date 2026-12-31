# End-to-end walkthrough — Blinkit Warehouse, Raebareli

A hands-on script to test and understand every feature of the WMS through the UI, playing every
role yourself. You build a new warehouse from nothing (Blinkit Warehouse, Raebareli, Uttar
Pradesh), receive a supplier truck, put the goods away, check and count the stock, then fill a
dark-store order from picking to dispatch.

Every menu name, button label, form field and permission below is taken from the code
(`apps/web/src/...` screens, `packages/shared/src/rbac.ts` permissions, `apps/api/src/...`
rules). Where the system does **not** have a feature you might expect (user sign-up, a separate
packing/QC station, delivery confirmation) the guide says so instead of inventing a screen.

The whole scenario (every code, quantity, status change and refusal below) was also run against
the real API on a fresh database before this guide was published.

**Time needed:** about 60–90 minutes.

---

## Contents

0. [Before you start](#0-before-you-start)
1. [The four roles and their test accounts](#1-the-four-roles-and-their-test-accounts)
2. [Warehouse configuration — Raebareli site, zones, aisles, bins](#2-warehouse-configuration)
3. [Partners and products (SKUs)](#3-partners-and-products-skus)
4. [Inbound — ASN, truck check-in, receiving](#4-inbound--asn-truck-check-in-receiving)
5. [Putaway — from the dock into storage bins](#5-putaway)
6. [Inventory check — stock, ledger, quarantine, cycle count](#6-inventory-check)
7. [Outbound — order, allocate, pick, pack check, dispatch](#7-outbound--order-to-dispatch)
8. [Final verification — dashboard, audit log, viewer](#8-final-verification)
9. [What the system does not do (yet)](#9-what-the-system-does-not-do-yet)
10. [Troubleshooting](#10-troubleshooting)

---

## 0. Before you start

### 0.1 Start the app with a clean database

Follow [docs/local-setup.md](docs/local-setup.md) until `pnpm dev` runs, then reset to a clean
demo database **without** the generated history (so the dashboard shows only what you do):

```powershell
pnpm db:reset --no-history
```

`db:reset` deletes everything in the database, so use a disposable one (`wms_dev`, `wms_test`).
Then start the app (`pnpm dev`) and open **http://localhost:5173**.

> **Why not a completely empty database?** There is no public sign-up: a new organization is
> created from the command line (`pnpm org:create`, see §1.4), and its admin then adds members
> on **Members**. For this walkthrough the reset is quicker: it creates the organization **Acme
> Distribution** (code `ACME`) with the four role accounts, plus a small demo warehouse `MAIN`.
> Everything in this walkthrough is created in a **new** warehouse, `RBL-01`, with its own
> codes, so the `MAIN` demo data never gets in the way. Whenever a screen offers a
> **Warehouse** filter, choose `RBL-01`.

### 0.2 How to read the steps

- **[Admin]**, **[Manager]**, **[Operator]**, **[Viewer]** at the start of a step = the role you
  must be signed in as. Steps a role cannot do are hidden from that role (no button, no menu
  item) and refused by the API.
- `Sidebar > Inbound` = click **Inbound** in the dark left sidebar (on a narrow window, open it
  with the **☰** button at the top left).
- **Code fields** (bins, items, partners) are "scan or type" boxes: type the code and press
  **Enter**. The box turns into a grey chip with the code; the **X** on the chip clears it.
  Codes are not case-sensitive (`rbl-a-01` = `RBL-A-01`).
- ✅ = what you should see if the step worked.

### 0.3 Switching roles quickly

Sign out with the **Sign out** icon (arrow) at the bottom of the sidebar, next to your name,
then sign in as the next role. Faster: keep **two windows** — a normal window signed in as
**Manager** and a private/InPrivate window signed in as **Operator**. Each window keeps its own
session.

---

## 1. The four roles and their test accounts

### 1.1 The roles (from `packages/shared/src/rbac.ts`)

| Role         | What it is for                                 | Can do                                                                                                                                                                                    | Cannot do                                                                                 |
| ------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Admin**    | Everything, including people and system checks | All permissions (18)                                                                                                                                                                      | —                                                                                         |
| **Manager**  | Runs the floor and the plan                    | Master data (create/edit), create ASNs and orders, allocate and release orders, adjust stock, create and approve counts, read members and the audit log, plus everything an Operator does | Ledger reconcile check (admin only)                                                       |
| **Operator** | Physical work on the floor                     | Check in trucks, receive, put away, pick, ship, move stock between bins, count bins, Operator view                                                                                        | Create ASNs/orders, master data changes, adjust stock, approve counts, members, audit log |
| **Viewer**   | Read-only (e.g. a client checking their stock) | See master data, inventory, inbound, outbound, counts                                                                                                                                     | Any change                                                                                |

### 1.2 The test accounts

The seed command, which the reset in §0.1 already ran, creates four ready-to-use accounts (with
no forced password change). To add your own people instead, see §1.4. These are your four test
accounts:

| Role     | Name shown      | Email (sign-in)             |
| -------- | --------------- | --------------------------- |
| Admin    | Alex Admin      | `admin@acme.example.com`    |
| Manager  | Morgan Manager  | `manager@acme.example.com`  |
| Operator | Olivia Operator | `operator@acme.example.com` |
| Viewer   | Victor Viewer   | `viewer@acme.example.com`   |

**Password** for all four: the `SEED_USER_PASSWORD` value in your `apps/api/.env`.

If they are ever missing (a new database), create them with:

```powershell
pnpm db:seed
```

### 1.3 Sign in once as each role and check what it sees

**Step 1.3.1 — [Admin]** Open http://localhost:5173 → the **Sign in** card. **Email**
`admin@acme.example.com`, **Password** your seed password → **Sign in**.
✅ The **Dashboard** opens. The sidebar shows all four groups: **Overview** (Dashboard),
**Operations** (Inbound, Outbound, Tasks, Scan, Operator view), **Inventory** (Inventory,
Counts), **Admin** (Master data, Members, Audit log, Status). The card at the bottom shows
"Alex Admin" and "Acme Distribution · admin".

**Step 1.3.2 — [Admin]** `Sidebar > Members`.
✅ Page **Organization members** lists the four accounts with **Role** admin / manager /
operator / viewer and **Status** Active.

**Step 1.3.3 — [Admin]** Click your name at the bottom of the sidebar → **My account**.
✅ Profile, role card and "What you can do" with **Full access** in every area. Use **Compare
roles** to preview what each role can do (display only, your access does not change). Sign out.

**Step 1.3.4 — [Manager]** Sign in as `manager@acme.example.com`.
✅ Same sidebar as Admin (Members and Audit log included). In **My account**, under Inventory,
the Admin-only item **Run integrity check** shows 🔒.

**Step 1.3.5 — [Operator]** Sign in as `operator@acme.example.com`.
✅ No **Members** or **Audit log** in the sidebar. **Operator view** is present.

**Step 1.3.6 — [Viewer]** Sign in as `viewer@acme.example.com`.
✅ No **Operator view**, **Members** or **Audit log**. Pages open read-only: no **New …**,
**Edit**, **Adjust** or **Move** buttons anywhere. Sign out.

### 1.4 Optional: onboard a new organization and its people

This is how a real client starts (details: `docs/local-setup.md`, "Onboard a new organization",
and ADR-0032). It is optional for the rest of the walkthrough, which uses the `ACME` accounts.

**Step 1.4.1 — Platform admin (terminal)** In the project folder run:

```powershell
pnpm org:create --code BLINKIT --name "Blinkit Raebareli" --admin-email admin@blinkit.example --admin-name "Riya Admin"
```

✅ A box shows a **temporary password** (format `XXXX-XXXX-XXXX-XXXX`). It is shown only
this once: copy it and share it privately with the new admin. Running the command again with
the same code or email is refused with a clear message and creates nothing.

**Step 1.4.2 — [New admin]** Sign in with `admin@blinkit.example` and the temporary password.
✅ The app opens **Set your new password** and nothing else (no sidebar). Enter the temporary
password, then a new one (12+ characters, not a common password, not containing your email
name) twice → **Set password and continue**. ✅ The app opens normally. The new organization is empty.

**Step 1.4.3 — [Admin]** `Sidebar > Members` → **Add member**: Full name `Omkar Operator`, Email
`operator@blinkit.example`, Role **Operator** → **Add member**.
✅ The **Member added** dialog shows the one-time password with **Copy**. The row shows
**Pending first sign-in**. Adding the same email again (any letter case, any organization)
shows "This email is already registered…" under **Email**.

**Step 1.4.4 — [New operator]** In a private window, sign in as `operator@blinkit.example` with
that password. ✅ Forced to **Set your new password**, then the Operator sidebar.

**Step 1.4.5 — [Admin]** On the operator's row open **Manage** and try **Change role**,
**Reset password** (a new one-time password; their open sessions end) and **Deactivate** (they
can no longer sign in; **Reactivate** restores it). Each asks for confirmation first. Your own row has no actions ("Use My account"), and the last
active admin can never be demoted or deactivated. Every change appears in **Audit log** under
**Organization & members**.

**Step 1.4.6 — Lost admin password (break-glass)** If the only admin is locked out:

```powershell
pnpm org:reset-admin --code BLINKIT --email admin@blinkit.example
```

✅ A new temporary password is printed once; all of that admin's sessions end.

---

## 2. Warehouse configuration

All of §2 and §3 is master data: **[Manager]** (or Admin). Sign in as
`manager@acme.example.com`.

### 2.1 Create the Raebareli warehouse

**Step 2.1.1 — [Manager]** `Sidebar > Master data` → tab **Warehouses**.
✅ Page **Warehouses** lists `MAIN` (the demo site).

**Step 2.1.2 — [Manager]** Click **New warehouse** and fill in:

| Field     | Value                                          |
| --------- | ---------------------------------------------- |
| Code      | `RBL-01`                                       |
| Name      | `Blinkit Warehouse – Raebareli, Uttar Pradesh` |
| Time zone | `Asia/Kolkata` (already filled in)             |

Click **Create**.
✅ Toast "Warehouse RBL-01 created"; the list shows `RBL-01` with **Status** Active.

> The code can never change afterwards (it is printed on labels). Codes allow letters, digits,
> `.`, `_` and `-`, no spaces, and are stored in capitals.

### 2.2 The layout you will build

The hierarchy is **Zone → Aisle → Rack → Level → Bin**; levels may be skipped (an aisle can hold
bins directly), never reversed. **Only bins hold stock.** Each location also has a **Type** that
tells the system what it is for. The rules that matter (from the API):

- the dock door you check a truck in at must be a **Bin** of type **Receiving**;
- damaged goods go automatically to the warehouse's first active **Bin** of type **Quarantine**;
- putaway only accepts a **Bin** of type **Storage**;
- picked goods go automatically to the first active **Bin** of type **Staging**;
- orders only reserve stock from **Storage** bins.

```
RBL-01  Blinkit Warehouse – Raebareli
├── RBL-RCV      Zone   Receiving   Inbound dock area
│   └── RBL-DOCK-01  Bin    Receiving   Dock door 1
├── RBL-STO      Zone   Storage     Ambient storage
│   ├── RBL-A        Aisle  Storage     Aisle A – staples
│   │   ├── RBL-A-01     Bin    Storage     Atta
│   │   └── RBL-A-02     Bin    Storage     Rice
│   └── RBL-B        Aisle  Storage     Aisle B – oils
│       └── RBL-B-01     Bin    Storage     Edible oil
├── RBL-QRN      Zone   Quarantine  Damaged goods
│   └── RBL-QRN-01   Bin    Quarantine  Quarantine cage
└── RBL-OUT      Zone   Staging     Dispatch area
    └── RBL-STG-01   Bin    Staging     Dispatch staging lane
```

> Why the `RBL-` prefix? A bin code only has to be unique **inside** its warehouse. If two
> warehouses both had `DOCK-01`, every "scan or type" box would ask which one you mean. The
> prefix keeps every scan unambiguous.

### 2.3 Create the locations

**Step 2.3.1 — [Manager]** `Sidebar > Master data` → tab **Locations**.

For **each row of the table below, in this order**, click **New location**, fill in the form
and click **Create**. The form fields are **Warehouse**, **Kind**, **Code**, **Parent**,
**Name (optional)**, **Type**.

- **Warehouse**: always `RBL-01 · Blinkit Warehouse – Raebareli, Uttar Pradesh`.
- Choose **Kind** _before_ **Parent**: the **Parent** list only offers locations of a higher
  kind in the chosen warehouse, shown as `path (Kind)`.
- Zones have no parent: leave **Parent** at "— none (top level) —".

| #   | Kind  | Code          | Parent (choose in the list) | Name (optional)       | Type       |
| --- | ----- | ------------- | --------------------------- | --------------------- | ---------- |
| 1   | Zone  | `RBL-RCV`     | — none (top level) —        | Inbound dock area     | Receiving  |
| 2   | Zone  | `RBL-STO`     | — none (top level) —        | Ambient storage       | Storage    |
| 3   | Zone  | `RBL-QRN`     | — none (top level) —        | Damaged goods         | Quarantine |
| 4   | Zone  | `RBL-OUT`     | — none (top level) —        | Dispatch area         | Staging    |
| 5   | Bin   | `RBL-DOCK-01` | `RBL-RCV (Zone)`            | Dock door 1           | Receiving  |
| 6   | Aisle | `RBL-A`       | `RBL-STO (Zone)`            | Aisle A – staples     | Storage    |
| 7   | Aisle | `RBL-B`       | `RBL-STO (Zone)`            | Aisle B – oils        | Storage    |
| 8   | Bin   | `RBL-A-01`    | `RBL-STO/RBL-A (Aisle)`     | Atta                  | Storage    |
| 9   | Bin   | `RBL-A-02`    | `RBL-STO/RBL-A (Aisle)`     | Rice                  | Storage    |
| 10  | Bin   | `RBL-B-01`    | `RBL-STO/RBL-B (Aisle)`     | Edible oil            | Storage    |
| 11  | Bin   | `RBL-QRN-01`  | `RBL-QRN (Zone)`            | Quarantine cage       | Quarantine |
| 12  | Bin   | `RBL-STG-01`  | `RBL-OUT (Zone)`            | Dispatch staging lane | Staging    |

✅ After each **Create**: toast "Location RBL-… created".

**Step 2.3.2 — [Manager]** On the **Locations** page set the filters to **Warehouse** `RBL-01`
and **All kinds**.
✅ 12 rows. The **Path** column reads e.g. `RBL-01 / RBL-STO/RBL-A/RBL-A-01`; **Type** badges:
Receiving and Staging in blue, Storage grey, Quarantine red.

> Kind, code, warehouse and parent are fixed once created; **Edit** only changes Name and Type.
> A mistake? **Deactivate** the location (it stays in history) and create the right one.

### 2.4 (Optional) Print QR labels for the new bins

**Step 2.4.1 — [Manager]** `Master data` → tab **Labels**. Keep **Location labels**, set the
warehouse filter to `RBL-01` (kind **BIN** if you only want bins), and type `RBL-` in the
filter box ("Filter, e.g. A-01").
✅ One QR label per location (it encodes `LOC:RBL-A-01` etc.). **Print N labels** opens the
browser's print dialog. You can scan these with the camera button in any "scan or type" box.

---

## 3. Partners and products (SKUs)

### 3.1 Supplier and customer

**Step 3.1.1 — [Manager]** `Master data` → tab **Partners** → **New partner**. Create the
supplier:

| Field        | Value                        |
| ------------ | ---------------------------- |
| Type         | Supplier                     |
| Code         | `SUP-LKO-AGRO`               |
| Company name | `Lucknow Agro Foods Pvt Ltd` |
| Email        | `orders@lucknowagro.example` |
| Phone        | `+91 522 400 1100`           |
| Address      | `Plot 12, Transport Nagar`   |
| City         | `Lucknow`                    |
| Postal code  | `226012`                     |
| Country      | `IN`                         |

**Create** → ✅ toast "Partner SUP-LKO-AGRO created", **Type** badge Supplier.

**Step 3.1.2 — [Manager]** **New partner** again for the customer (the dark store you will
ship to):

| Field        | Value                                         |
| ------------ | --------------------------------------------- |
| Type         | Customer                                      |
| Code         | `BLK-DS-RBL01`                                |
| Company name | `Blinkit Dark Store – Civil Lines, Raebareli` |
| Email        | `rbl01.store@blinkit.example`                 |
| Phone        | `+91 535 270 0001`                            |
| Address      | `12 Civil Lines Road`                         |
| City         | `Raebareli`                                   |
| Postal code  | `229001`                                      |
| Country      | `IN`                                          |

**Create** → ✅ toast "Partner BLK-DS-RBL01 created", **Type** badge Customer.

> The ASN form only accepts a **Supplier**, the order form only a **Customer**; type and code
> are fixed after creation.

### 3.2 Products (Items)

**Step 3.2.1 — [Manager]** `Master data` → tab **Items** → **New item**, once per row. Fields:
**SKU**, **Name**, **Description (optional)**, **Home bin (optional)**, **Barcodes (optional)**.
The **Home bin** list shows storage bins as `warehouse · code`.

| SKU            | Name                  | Description (optional)  | Home bin (optional) | Barcodes (optional) |
| -------------- | --------------------- | ----------------------- | ------------------- | ------------------- |
| `BLK-ATTA-5KG` | Whole Wheat Atta 5 kg | Chakki atta, 5 kg bag   | `RBL-01 · RBL-A-01` | `8909990000011`     |
| `BLK-RICE-1KG` | Basmati Rice 1 kg     | Long grain, 1 kg pack   | `RBL-01 · RBL-A-02` | `8909990000028`     |
| `BLK-OIL-1L`   | Mustard Oil 1 L       | Kachi ghani, 1 L bottle | `RBL-01 · RBL-B-01` | `8909990000035`     |

**Create** each → ✅ toast "Item BLK-… created"; the list shows **Home bin** `RBL-01 · RBL-A-01`
etc. and the barcode.

> The **home bin** is what putaway suggests first and what picking prefers. The barcode works
> everywhere a SKU is asked for: typing `8909990000011` finds `BLK-ATTA-5KG`.

**Step 3.2.2 — [Viewer] (check)** Sign in as the viewer, open `Master data` → **Items**.
✅ The three items are visible but there is no **New item**, **Import CSV**, **Edit** or
**Deactivate**. Sign back in as **Manager**.

---

## 4. Inbound — ASN, truck check-in, receiving

The flow: **Open** (announced) → **Arrived** (truck checked in) → **Receiving** (first carton
received) → **Received** (receiving completed, putaway tasks created) → **Closed** (last putaway
done).

The system uses an **ASN** (Advance Shipping Notice: what the supplier says is on the truck) as
the inbound document. There is no separate purchase-order screen.

### 4.1 Create the ASN

**Step 4.1.1 — [Manager]** `Sidebar > Inbound`.
✅ Page **Inbound deliveries (ASNs)** (it already lists the demo ASN-1001 for `MAIN`).

**Step 4.1.2 — [Manager]** Click **New ASN**. Dialog **New ASN**:

| Field                    | Value                                                |
| ------------------------ | ---------------------------------------------------- |
| ASN number               | `ASN-RBL-0001`                                       |
| Warehouse                | `RBL-01` (you must choose: there are two warehouses) |
| Supplier                 | type `SUP-LKO-AGRO`, press **Enter**                 |
| Expected date (optional) | today's date                                         |
| Notes (optional)         | `Weekly staples replenishment`                       |

**Lines** (line 1 exists already; **Add line** for lines 2 and 3). For each line type the SKU in
**Item**, press **Enter**, then fill **Expected qty**:

| #   | Item           | Expected qty |
| --- | -------------- | ------------ |
| 1   | `BLK-ATTA-5KG` | `50`         |
| 2   | `BLK-RICE-1KG` | `40`         |
| 3   | `BLK-OIL-1L`   | `30`         |

Click **Create ASN**.
✅ Toast "ASN-RBL-0001 created" and the ASN page opens: title `ASN-RBL-0001` with status
**Open**, subtitle "Lucknow Agro Foods Pvt Ltd (SUP-LKO-AGRO) → RBL-01 · expected …", the
progress boxes **Created** (with a time) / **Arrived** / **Received** / **Closed** (—), and the
**Lines** table with Expected 50 / 40 / 30, Good 0, Damaged 0, Check "—".
The Manager sees **Edit** and **Cancel ASN** (allowed only while Open) and also **Check in
truck**, because a Manager has every Operator permission. In this walkthrough the Operator does
the dock work.

### 4.2 Check in the truck

Sign in as **Operator** (or switch to your Operator window).

**Step 4.2.1 — [Operator]** `Sidebar > Inbound` → click **ASN-RBL-0001** in the **ASN** column.
✅ The Operator sees **Check in truck** (no Edit/Cancel).

**Step 4.2.2 — [Operator]** Click **Check in truck**. Dialog **Check in ASN-RBL-0001**:

| Field                            | Value                               |
| -------------------------------- | ----------------------------------- |
| Carrier                          | `Shree Ram Roadways`                |
| Trailer / vehicle no. (optional) | `UP33 AT 4521`                      |
| Dock door                        | type `RBL-DOCK-01`, press **Enter** |

Click **Check in**.
✅ Toast "ASN-RBL-0001 checked in at RBL-DOCK-01". Status **Arrived**; the **Arrived** box shows
the time and "Shree Ram Roadways · UP33 AT 4521 · RBL-DOCK-01". A yellow panel **Receive at
RBL-DOCK-01** appears, with **Complete receiving** at the top.

> Try it: a dock door must be a **Receiving bin**. Entering `RBL-A-01` here is refused with
> "RBL-A-01 is a STORAGE bin; trucks check in at a RECEIVING bin (dock door)."

### 4.3 Receive the goods

The receive panel records one receipt per press: **Item**, **Quantity**, **Condition** (**Good**
or **Damaged → quarantine**), **Note (optional)**, then **Receive**. After each press the form
clears for the next carton.

**Step 4.3.1 — [Operator]** Receipt 1: **Item** `BLK-ATTA-5KG` + **Enter**, **Quantity** `50`,
**Condition** **Good** → **Receive**.
✅ Toast "Received 50 × BLK-ATTA-5KG GOOD → RBL-DOCK-01". Status changes **Arrived →
Receiving**. A **Received** table appears (When, Item, Qty, Condition `good`, Bin `RBL-DOCK-01`,
By Olivia Operator). Line 1 shows Good 50, Check **OK**.

**Step 4.3.2 — [Operator]** Receipt 2: **Item** `BLK-RICE-1KG`, **Quantity** `38`, **Good** →
**Receive**.
✅ Line 2 Good 38, Check **short** (38 of 40 so far).

**Step 4.3.3 — [Operator]** Receipt 3 (two torn bags): **Item** `BLK-RICE-1KG`, **Quantity**
`2`, click **Damaged → quarantine**, **Note** `2 bags torn in transit` → **Receive**.
✅ Toast "Received 2 × BLK-RICE-1KG DAMAGED → quarantine". In **Received** the row shows
Condition `damaged` and Bin **`RBL-QRN-01`** (the system chose the warehouse's quarantine bin).
Line 2: Good 38, Damaged 2 (red), Check **damaged**.

**Step 4.3.4 — [Operator]** Receipt 4: **Item** `BLK-OIL-1L`, **Quantity** `30`, **Good** →
**Receive**.
✅ Line 3 Good 30, Check **OK**.

> **Made a mistake?** While receiving is open each receipt row has **Void** → **Confirm void**
> (or **Keep**). It reverses that receipt in the ledger; then receive the right quantity.

### 4.4 Complete receiving

**Step 4.4.1 — [Operator]** Click **Complete receiving** (top right).
✅ Dialog **Complete receiving ASN-RBL-0001?** lists `BLK-RICE-1KG` **damaged** "expected 40,
good 38, damaged 2" and says "118 good unit(s) wait at RBL-DOCK-01; putaway tasks will be
created. Receiving can't be reopened."

**Step 4.4.2 — [Operator]** Click **Complete receiving** in the dialog.
✅ Toast "ASN-RBL-0001 received: 3 putaway task(s) created". Status **Received**; the
**Received** progress box has a time. A **Discrepancy report** appears: "Expected 120, received
118 good and 2 damaged.", `BLK-RICE-1KG` **damaged** "variance 0, 2 damaged in quarantine", and
"Putaway: 0 done, 3 open · open putaway tasks". **Print** prints the report.

---

## 5. Putaway

Received goods wait on the dock (`RBL-DOCK-01`). Completing receiving created one **Put away**
task per item, each suggesting the item's home bin.

### 5.1 Find the tasks

**Step 5.1.1 — [Operator]** `Sidebar > Tasks` (or the **open putaway tasks** link on the ASN).
✅ Page **Tasks**, view **To do**: three rows, e.g. **Put away 50 × BLK-ATTA-5KG**, **From →
to** `RBL-DOCK-01 → RBL-A-01`, **For** `ASN-RBL-0001`, **Status** Open, and an **Open** link.
(Also `BLK-RICE-1KG` 38 → `RBL-A-02` and `BLK-OIL-1L` 30 → `RBL-B-01`.)

### 5.2 Put away the atta (desktop)

**Step 5.2.1 — [Operator]** Click **Open** on the `BLK-ATTA-5KG` row.
✅ Putaway screen: "Putaway · Open · ASN-RBL-0001", **50 × BLK-ATTA-5KG**, **From**
`RBL-DOCK-01` → **Go to** `RBL-A-01` (large, green).

**Step 5.2.2 — [Operator]** Click **Start** (claims the task so nobody else takes it).
✅ The subtitle reads "Putaway · In progress · Olivia Operator"; **Start** becomes **Give back**.

**Step 5.2.3 — [Operator]** In **Scan the bin** type `RBL-A-01` + **Enter** → click **Confirm
putaway**.
✅ Toast "Put away 50 × BLK-ATTA-5KG in RBL-A-01". Green **Done** banner and a **Next task**
button.

### 5.3 Put away the rice (Operator view, the phone screen)

**Step 5.3.1 — [Operator]** Click **Next task**, or go to `Sidebar > Operator view` and press the
big blue **Next task** button.
✅ The next oldest open task opens (it is claimed for you automatically): **38 ×
BLK-RICE-1KG**, **Go to** `RBL-A-02`.

> **Operator view** (`/ops`) is the same work laid out for a phone: one big button, large codes,
> chips to choose **All work** / **Put away** / **Pick** / **Count**. Opened on a phone it beeps
> on good and wrong scans and offers the camera to scan QR labels.

**Step 5.3.2 — [Operator]** **Scan the bin** `RBL-A-02` + **Enter** → **Confirm putaway**.
✅ Toast "Put away 38 × BLK-RICE-1KG in RBL-A-02".

### 5.4 Put away the oil — and see the system's checks

**Step 5.4.1 — [Operator]** **Next task** → **30 × BLK-OIL-1L**, **Go to** `RBL-B-01`.

**Step 5.4.2 — [Operator] (try the rules, optional)**

- Scan `RBL-QRN-01` → **Confirm putaway**. ✅ First the form asks **Why not RBL-B-01?** (any bin
  other than the suggested one needs a reason). Choose **Suggested bin is full** and confirm.
  ✅ The API refuses it: "RBL-QRN-01 is a QUARANTINE bin; put away into a STORAGE bin." Nothing
  moved.
- Clear the bin with the **X** on the chip.

**Step 5.4.3 — [Operator]** **Scan the bin** `RBL-B-01` + **Enter** → **Confirm putaway**.
✅ Toast "Put away 30 × BLK-OIL-1L in RBL-B-01".

### 5.5 Check the ASN closed itself

**Step 5.5.1 — [Operator or Manager]** `Sidebar > Inbound` → `ASN-RBL-0001`.
✅ Status **Closed**; the **Closed** progress box has a time; "Putaway: 3 done, 0 open".
In the list, **Received / expected** reads `120 / 120` (good + damaged).

---

## 6. Inventory check

### 6.1 Stock by bin

**Step 6.1.1 — [Manager]** `Sidebar > Inventory` → tab **Stock**. Set **Warehouse** to `RBL-01`.
✅ Four rows (bins with zero stock are hidden unless you tick **Show empty bins**):

| Bin                       | Item           | On hand | Allocated | Available |
| ------------------------- | -------------- | ------- | --------- | --------- |
| `RBL-A-01`                | `BLK-ATTA-5KG` | 50      | 0         | 50        |
| `RBL-A-02`                | `BLK-RICE-1KG` | 38      | 0         | 38        |
| `RBL-B-01`                | `BLK-OIL-1L`   | 30      | 0         | 30        |
| `RBL-QRN-01` (quarantine) | `BLK-RICE-1KG` | 2       | 0         | 2         |

Under each bin the path, e.g. `RBL-01 / RBL-STO/RBL-A/RBL-A-01`. The dock `RBL-DOCK-01` is empty
(tick **Show empty bins** to see it at 0).

**Step 6.1.2 — [Manager]** Type `rice` in **Search SKU, item name or bin…**.
✅ Only the two rice rows.

### 6.2 The ledger (every movement, never edited)

**Step 6.2.1 — [Manager]** On the `RBL-A-01` row click **History**.
✅ Tab **Ledger** opens filtered to that bin and item: a **move** row **Change** +50,
**Balance** 50, **Why** ASN-RBL-0001, **By** Olivia Operator.

**Step 6.2.2 — [Manager]** Clear the **Bin** and **Item** chips (their **X**) and set the
movement type filter to **Receipt**.
✅ The four receipts from §4.3 (+50, +38, +2, +30) at the top, the +2 in `RBL-QRN-01`. (The
ledger lists every warehouse; the **Bin** column shows `RBL-DOCK-01 RBL-01`.)

### 6.3 Write off the damaged rice (stock adjustment)

**Step 6.3.1 — [Manager]** Back on **Stock** (warehouse `RBL-01`), on the `RBL-QRN-01` row click
**Adjust**. Dialog **Adjust stock**, with **Bin** and **Item** filled in:

| Field           | Value                   |
| --------------- | ----------------------- |
| Change          | Remove stock (−)        |
| Quantity        | `2`                     |
| Reason          | Damaged                 |
| Note (optional) | `Torn bags written off` |

Click **Adjust**.
✅ The quarantine row disappears (0 on hand). The ledger shows an **adjustment** row −2, **Why**
"Damaged" with your note.

> Operators can **Move** stock between bins but cannot **Adjust**; that needs the Manager.

### 6.4 Cycle count (blind count + approval)

**Step 6.4.1 — [Manager]** `Sidebar > Counts` → **New count**. Dialog **New cycle count**:

| Field            | Value                                                |
| ---------------- | ---------------------------------------------------- |
| Warehouse        | `RBL-01`                                             |
| Bins to count    | type `RBL-A-01`, press **Enter** (it becomes a chip) |
| Notes (optional) | `Spot check – atta`                                  |

Click **Create count**.
✅ Toast "CC-000N created: 1 bin(s) to count" (N is the next number, e.g. `CC-0003`). The count
page shows status **Counting** and "Waiting for 1 bin(s)".

**Step 6.4.2 — [Operator]** `Sidebar > Tasks` → the row **Count bin RBL-A-01** ("blind: find out
what is there") → **Open**.
✅ Screen **Count everything in this bin**. The operator is **not** shown the expected quantity.

**Step 6.4.3 — [Operator]** **1. Scan bin RBL-A-01**: type `RBL-A-01` + **Enter**. Under **2.
Scan each item you find and type how many**: **Item** `BLK-ATTA-5KG` + **Enter**, **How many**
`49`, **Add**. Click **Confirm count (1 item)**.
✅ Toast "RBL-A-01 counted: 1 item(s) recorded".

**Step 6.4.4 — [Manager]** `Sidebar > Counts` → open the count.
✅ Status **In review**; the bin card compares expected 50 with counted 49 (difference −1).

**Step 6.4.5 — [Manager]** Click **Approve**.
✅ Toast "CC-000N approved; stock corrected"; status **Closed**. **Inventory > Stock** now shows
`RBL-A-01` **49**; the ledger has an **adjustment** row −1, **Why** "Count variance" and the
count number.

> With a big difference you would instead tick the bin and press **Recount selected (1)**: a new
> blind count, keeping this attempt as history.

---

## 7. Outbound — order to dispatch

The flow: **Open** → **Allocated** (stock reserved) → **Picking** (released, pick tasks created)
→ **Picked** (all in staging) → **Shipped**.

### 7.1 Create the dark-store order

**Step 7.1.1 — [Manager]** `Sidebar > Outbound` → page **Sales orders** → **New order**. Dialog
**New sales order**:

| Field              | Value                                 |
| ------------------ | ------------------------------------- |
| Order number       | `SO-RBL-0001`                         |
| Warehouse          | `RBL-01`                              |
| Customer           | type `BLK-DS-RBL01`, press **Enter**  |
| Ship by (optional) | today's date                          |
| Notes (optional)   | `Morning replenishment – Civil Lines` |

**Lines** (**Add line** for 2 and 3):

| #   | Item           | Quantity |
| --- | -------------- | -------- |
| 1   | `BLK-ATTA-5KG` | `20`     |
| 2   | `BLK-RICE-1KG` | `15`     |
| 3   | `BLK-OIL-1L`   | `10`     |

Click **Create order**.
✅ Toast "SO-RBL-0001 created"; the order page opens with status **Open**, "RBL-01 → Blinkit Dark
Store – Civil Lines, Raebareli (BLK-DS-RBL01) · ship by …", progress boxes **Created** /
**Allocated** / **Released** / **Picked** / **Shipped**, and lines Ordered 20 / 15 / 10, Reserved
/ Picked / Shipped 0. Buttons: **Edit**, **Cancel order**, **Allocate stock**.

### 7.2 Allocate (reserve) the stock

**Step 7.2.1 — [Manager]** Click **Allocate stock**.
✅ Toast "SO-RBL-0001: all 45 unit(s) reserved". Status **Allocated**. A **Reservations** table:
`BLK-ATTA-5KG` from bin `RBL-A-01` qty 20 **reserved**, `BLK-RICE-1KG` from `RBL-A-02` 15,
`BLK-OIL-1L` from `RBL-B-01` 10.

**Step 7.2.2 — [Manager] (check)** `Inventory > Stock`, warehouse `RBL-01`.
✅ `RBL-A-01`: On hand 49, Allocated 20, Available 29 (and likewise 38/15/23 and 30/10/20).
Reserved units can't be taken by another order or moved away.

> Not enough stock? The order becomes **Partially allocated** with **Allocate again** and
> **Release as is**. Quarantine stock is never allocated: only Storage bins count.

### 7.3 Release to picking

**Step 7.3.1 — [Manager]** On `SO-RBL-0001` click **Release to picking**.
✅ Toast "SO-RBL-0001: 3 pick task(s) created". Status **Picking**; under **Reservations**
"Picking: 0 done, 3 open · pick tasks".

### 7.4 Pick (scan bin + scan item)

**Step 7.4.1 — [Operator]** `Sidebar > Operator view` → **Next task** (or `Sidebar > Tasks` →
**Pick 20 × BLK-ATTA-5KG** → **Open** → **Start**).
✅ Pick screen: **Pick 20 × BLK-ATTA-5KG**, **Go to** `RBL-A-01` → **Bring to** `RBL-STG-01`.

**Step 7.4.2 — [Operator]** **1. Scan bin RBL-A-01**: `RBL-A-01` + **Enter**. **2. Scan item
BLK-ATTA-5KG**: type the barcode `8909990000011` + **Enter** (the SKU works too). Click **Confirm
pick**.
✅ Toast "Picked 20 × BLK-ATTA-5KG → RBL-STG-01"; green banner "Picked and in staging".

> Try it (optional): scanning the wrong bin shows "Wrong bin: this is …, go to RBL-A-01"; the
> wrong item shows "Wrong item: this is …, pick BLK-ATTA-5KG". Nothing is posted until both
> match. This double scan is the system's picking quality check.

**Step 7.4.3 — [Operator]** **Next task** → **Pick 15 × BLK-RICE-1KG**: bin `RBL-A-02`, item
`BLK-RICE-1KG` → **Confirm pick**.

**Step 7.4.4 — [Operator]** **Next task** → **Pick 10 × BLK-OIL-1L**: bin `RBL-B-01`, item
`8909990000035` → **Confirm pick**.
✅ After the last pick **Next task** says nothing is waiting.

**Step 7.4.5 — [Operator]** `Sidebar > Outbound` → `SO-RBL-0001`.
✅ Status **Picked**; lines Picked 20 / 15 / 10; reservations show **in staging**. Buttons
**Ship** and **Packing slip** appear.

### 7.5 Pack check — the packing slip

The system has **no separate packing or QC station** (no pack status, cartons or weights). The
quality check is the bin + item scan at picking (§7.4), and the packing slip is the paperwork
that goes in the crate.

**Step 7.5.1 — [Operator]** Click **Packing slip**.
✅ **Packing slip** `SO-RBL-0001`, warehouse "Blinkit Warehouse – Raebareli, Uttar Pradesh",
**Ship to** the dark store with its address, **Shipment** "Not shipped yet (draft)", lines with
**SKU**, **Description**, **UoM** EA, **Ordered**, **Shipped** 0. Check the staged goods in
`RBL-STG-01` against this list, then **Print** (or save as PDF). **Back to SO-RBL-0001**.

### 7.6 Dispatch

**Step 7.6.1 — [Operator]** On `SO-RBL-0001` click **Ship**. Dialog **Ship SO-RBL-0001** ("45
unit(s) waiting in staging leave the warehouse."):

| Field                      | Value           |
| -------------------------- | --------------- |
| Carrier                    | `Blinkit Fleet` |
| Tracking number (optional) | `RBL-DSP-0001`  |

Click **Confirm shipment**.
✅ Toast "SO-RBL-0001 shipped with Blinkit Fleet". Status **Shipped**; the **Shipped** progress
box has a time; a **Shipped** panel shows "Blinkit Fleet · tracking RBL-DSP-0001 · time · Olivia
Operator"; lines Shipped 20 / 15 / 10.

**Step 7.6.2 — [Operator]** Open **Packing slip** again.
✅ **Shipment** now shows the carrier, tracking number and time; **Shipped** = **Ordered**,
**Short** "—".

> Delivery at the dark store is outside this system: the order's last state is **Shipped**.

### 7.7 Stock after dispatch

**Step 7.7.1 — [Manager]** `Inventory > Stock`, warehouse `RBL-01`.
✅

| Bin        | Item           | On hand | Allocated | Available |
| ---------- | -------------- | ------- | --------- | --------- |
| `RBL-A-01` | `BLK-ATTA-5KG` | 29      | 0         | 29        |
| `RBL-A-02` | `BLK-RICE-1KG` | 23      | 0         | 23        |
| `RBL-B-01` | `BLK-OIL-1L`   | 20      | 0         | 20        |

Staging `RBL-STG-01` is empty again (tick **Show empty bins** to see it at 0).

**Step 7.7.2 — [Manager]** Tab **Ledger**.
✅ **pick** rows (bin → `RBL-STG-01`) and **ship** rows (out of `RBL-STG-01`) with reference
`SO-RBL-0001`.

---

## 8. Final verification

**Step 8.1 — [Manager]** `Sidebar > Dashboard`, **Warehouse** `RBL-01`, then the refresh button.
✅ **Units on hand** 72, **Items in stock** 3, **Storage bins used** 3. **Inbound** panel shows
ASNs by status (1 Closed) and today's received units; **Outbound** shows 1 Shipped order and 45
**Units shipped today**; **Units moved** chart has today's bar.

**Step 8.2 — [Manager]** `Sidebar > Audit log`.
✅ Who did what and when: the warehouse, locations, partners and items you created; the ASN
created, checked in, completed and closed; the count created, counted, in review and approved;
the order created, allocated, released, picked and shipped — each with the user (Morgan Manager
or Olivia Operator). Stock adjustments and moves are not repeated here: their record is the
**Ledger** (with the user in **By**).

**Step 8.3 — [Manager]** `Sidebar > Scan`, type `RBL-A-01` + **Enter**.
✅ Page **Scan or enter** recognises the bin and links to its stock; try `BLK-OIL-1L` or the
barcode `8909990000035` too.

**Step 8.4 — [Viewer]** Sign in as `viewer@acme.example.com`. Open **Inbound** →
`ASN-RBL-0001`, **Outbound** → `SO-RBL-0001`, **Inventory**, **Counts**.
✅ Everything is visible, nothing can be changed: no **Check in truck**, **Allocate stock**,
**Ship**, **Adjust**, **Move** or **New …** buttons. No **Audit log** or **Members** in the
sidebar.

**Step 8.5 — [Admin]** `Sidebar > Status`.
✅ API and database healthy.

🎉 You have taken one delivery from truck to shelf and one order from shelf to truck, as all four
roles.

---

## 9. What the system does not do (yet)

| You might expect                          | In this system                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| Public sign-up / email invitations        | No. An admin adds members on **Members** and shares the one-time password privately (§1.4). |
| Create a new organization (tenant)        | Command line only: `pnpm org:create` (platform admin). There is no organization screen.     |
| Delete a user                             | No. **Deactivate** removes access but keeps the history (audit, ledger) intact.             |
| Purchase orders                           | Inbound starts at the **ASN**.                                                              |
| Packing station / QC status / cartons     | Pick = scan bin + scan item; then the **Packing slip** and **Ship**.                        |
| Delivery confirmation / proof of delivery | The last status is **Shipped**.                                                             |
| Backorders for short shipments            | **Release as is** ships short; the slip shows the short quantity.                           |
| Units other than "each"                   | Every item is counted in EA.                                                                |

---

## 10. Troubleshooting

| Message / symptom                                                | Cause and fix                                                                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| "No active location "…"" in a code box                           | Typo, or the location is inactive. Check `Master data > Locations` (filter **All**).                    |
| A code box offers a list of several matches                      | The same code exists in two warehouses: pick the `RBL-01` one (or use the `RBL-` codes).                |
| Check in refused for the dock door                               | The dock must be a **Bin** of type **Receiving** (`RBL-DOCK-01`).                                       |
| "This warehouse has no active QUARANTINE bin for damaged goods…" | Create `RBL-QRN-01` (§2.3, row 11) before receiving damaged units.                                      |
| "… put away into a STORAGE bin."                                 | Putaway only accepts **Storage** bins.                                                                  |
| "… isn't the suggested bin …. Choose a reason."                  | Choose a reason in **Why not …?** (and a note for **Other**).                                           |
| "This warehouse has no active STAGING bin for picked goods…"     | Create `RBL-STG-01` (§2.3, row 12) before releasing an order.                                           |
| Order stays **Partially allocated**                              | Not enough available stock in **Storage** bins. Receive more, **Allocate again**, or **Release as is**. |
| "Someone else changed this record…"                              | Another window saved first. The page refreshed; do the action again.                                    |
| A button described here is missing                               | You are signed in as a role without that permission (see §1.1), or the document is in another status.   |
| "… is already being counted in CC-…"                             | Finish or **Cancel count** on the open count for that bin first.                                        |
| Want to run the walkthrough again                                | `pnpm db:reset --no-history` (deletes everything), then start at §1.3.                                  |
