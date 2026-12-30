# Phase 4 — Inventory core: ledger, balances, adjustments, moves

- **Date:** 2026-12-28
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16 on port 5435)
- **Commits:** none yet (by decision)

---

## 1. Goal

Make stock **provable**: every number on screen can be traced to immutable ledger rows that
say who changed it, when and why. Build the **single write path** that every later phase
(receiving, putaway, picking, shipping, counts) uses, and make it correct under concurrent
users and unreliable networks. Concretely:

- `inventory_transactions` (append-only ledger) + `inventory_balances` (on hand / allocated);
- `postMovement()`: the only code that changes stock;
- adjustments (managers, with a reason) and bin-to-bin moves (operators);
- `Idempotency-Key` on every stock POST: retries post once;
- Stock and Ledger screens, Adjust/Move dialogs, a "stock here" panel on the scan page;
- demo opening stock; "a bin or item with stock can't be deactivated".

---

## 2. What changed

### `packages/shared`

| File               | Change                                                                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/inventory.ts` | **New.** Movement types, adjustment reasons (+ labels), `QuantitySchema`, `IDEMPOTENCY_HEADER`, Balance / LedgerEntry / list queries, `CreateAdjustment`, `CreateMove`, `MovementResult`, `ReconcileReport` |
| `src/errors.ts`    | `INSUFFICIENT_STOCK`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_IN_PROGRESS`                                                                                                       |
| `src/rbac.ts`      | `inventory:move` (operator+), `inventory:reconcile` (admin); test added                                                                                                                                     |

### `apps/api` — database

| File                                                               | Purpose                                                                                                                        |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `src/db/schema/inventory.ts`                                       | Two tables, composite tenant FKs, CHECKs (`on_hand ≥ 0`, `allocated ≤ on_hand`, adjustment needs reason), time-ordered indexes |
| `drizzle/0003_inventory_ledger_balances.sql`                       | Generated                                                                                                                      |
| `drizzle/0004_inventory_ledger_append_only.sql`                    | Hand-written trigger: UPDATE/DELETE on the ledger raise an error                                                               |
| `seed-data/opening-stock.csv`, `src/db/seed/opening-stock-seed.ts` | SKU-200 ×40 in A-01-03, ×12 in A-01-04; SKU-300 ×25 in B-01-01, posted once as INITIAL_STOCK                                   |
| `src/db/seed/master-data-seed.ts`                                  | `seedActorContext()` extracted for reuse; `cli/seed.ts`, `cli/reset.ts` call the stock seed                                    |

### `apps/api` — code

| Path                                                                | Purpose                                                                                                                                                     |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modules/inventory/inventory.posting.ts`                            | **`postMovement()`**: validate bins/items (FOR SHARE), create + lock balances in fixed order (FOR UPDATE), check stock, insert ledger rows, update balances |
| `modules/inventory/inventory.repository.ts`                         | Locks, ledger insert, balance list (subtree, item, search, keyset), ledger list (time keyset), `stockSummary`, reconcile query                              |
| `modules/inventory/inventory.service.ts`                            | `adjust`, `move`, `listBalances`, `listLedger`, `reconcile`; one transaction incl. idempotency completion                                                   |
| `modules/inventory/inventory.routes.ts`                             | 5 endpoints with permissions; POSTs: permission → validate → idempotency → handler                                                                          |
| `middleware/idempotency.ts`, `lib/idempotency.ts`                   | Claim / replay / mismatch / in-progress / release / stale reclaim                                                                                           |
| `lib/request-context.ts`                                            | `idempotencyKey` on the context                                                                                                                             |
| `lib/keyset.ts`, `lib/search.ts`, `lib/guards.ts`                   | **Moved** from `masterdata/common/` (now shared by two modules); imports updated                                                                            |
| `masterdata/locations/location.service.ts`, `items/item.service.ts` | 422 `IN_USE` when deactivating something that holds stock                                                                                                   |
| `app.ts`                                                            | Mounts `/inventory` behind `authenticate`                                                                                                                   |

### `apps/api` — tests (+21 → 113)

`modules/inventory/inventory.int.test.ts` (20): adjust/ledger/balances, two-row move, insufficient
stock (no change), allocated stock protected, BIN / warehouse / tenant / item rules, validation,
role matrix, tenant isolation, balance filters + paging, ledger paging + filters, key required,
replay, parallel double tap, release on failure + in-progress 409 + stale reclaim, append-only
trigger + CHECK, IN_USE guards, **20 parallel adjustments**, **racing overdraw**, **opposite moves
without deadlock**, reconcile detects a mismatch. `db/seed/seed.int.test.ts` (+1): opening
stock once, not on re-run.

### `apps/web`

| Path                                                                       | Purpose                                                                               |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `features/inventory/api.ts`                                                | `useBalances`, `useLedger`, `useStockCommand` (sends the Idempotency-Key)             |
| `features/inventory/record-picker.tsx`                                     | Pick a bin/item by scanning or typing its code (CodeInput + exact lookup)             |
| `features/inventory/stock-dialogs.tsx`                                     | Adjust and Move forms (RHF + shared schemas), one key per opened dialog               |
| `features/inventory/stock-page.tsx`                                        | Stock list: search, warehouse, show-empty, URL filters, row History / Move / Adjust   |
| `features/inventory/ledger-page.tsx`                                       | Ledger: newest first, type filter, coloured deltas, running balance, reason/note/user |
| `features/inventory/stock-panel.tsx`                                       | "Stock here" under scan results                                                       |
| `features/inventory/{inventory-layout,filter-chip,links,use-cursor-stack}` | Tabs, chips, deep links, keyset pager                                                 |
| `app/router.tsx`, `app/root-layout.tsx`, `features/scan/scan-page.tsx`     | Lazy `/inventory/*` routes, nav link, panel                                           |

### Docs

ADR [0016](../adr/0016-idempotency-keys-for-stock-changes.md) and
[0017](../adr/0017-stock-posting-lock-order-and-double-entry.md); handbook
[07 §3](../handbook/07-wms-domain.md#3-inventory-core-ledger-balances-movements),
[03 §13](../handbook/03-database.md#13-phase-4-patterns-append-only-triggers-row-locks-deadlocks),
[04 §12](../handbook/04-backend.md#12-idempotent-commands-phase-4); conventions, glossary,
architecture, demo script, READMEs, CHANGELOG.

---

## 3. Data flow walkthrough — a move

```mermaid
sequenceDiagram
  participant U as Move dialog (React)
  participant Q as TanStack Query
  participant E as Express
  participant I as idempotency
  participant S as inventory.service
  participant P as postMovement
  participant D as PostgreSQL
  U->>U: scan item + from/to bins (lookup), qty validated by QuantitySchema
  U->>Q: mutate {kind:'moves', body, key}
  Q->>E: POST /api/v1/inventory/moves  Bearer JWT · Idempotency-Key
  E->>E: authenticate → requirePermission(inventory:move) → validate(CreateMoveSchema)
  E->>I: claim key (INSERT … ON CONFLICT DO NOTHING)
  I->>S: move(ctx{orgId, userId, idempotencyKey}, body)
  S->>D: BEGIN
  S->>P: lines [from −n, to +n]
  P->>D: SELECT locations, items … FOR SHARE (active BIN? same warehouse? active item?)
  P->>D: INSERT balances ON CONFLICT DO NOTHING · SELECT … ORDER BY location_id,item_id FOR UPDATE
  P->>P: from.onHand − n ≥ allocated? else 422 INSUFFICIENT_STOCK
  P->>D: INSERT 2 ledger rows (balance_after) · UPDATE 2 balances
  S->>D: SELECT entries of the movement · UPDATE idempotency_keys → completed + response
  S->>D: COMMIT
  E-->>Q: 201 {movementId, type:'MOVE', entries:[…]}
  Q->>Q: invalidate ['inventory'] → Stock, Ledger, scan panel refetch
  U->>U: toast "Moved 5 SKU-200: A-01-03 → A-01-02"
```

On error (say 422), the transaction rolls back (no ledger rows, no balance change), the
`finish` hook releases the key, and the field error `body.qty` shows under Quantity.

---

## 4. Key concepts introduced

| Concept                                              | Where to read                                                                          |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Ledger vs balances, on hand / allocated / available  | [07 §3.1–3.2](../handbook/07-wms-domain.md#3-inventory-core-ledger-balances-movements) |
| Movements, double entry, adjustment reasons          | 07 §3.3, [ADR-0017](../adr/0017-stock-posting-lock-order-and-double-entry.md)          |
| Append-only trigger                                  | 03 §13.2                                                                               |
| Row locks (`FOR UPDATE` / `FOR SHARE`), lost updates | 03 §13.3                                                                               |
| Deadlocks and a global lock order                    | 03 §13.4                                                                               |
| Insert-if-missing under concurrency                  | 03 §13.5                                                                               |
| Keyset on timestamps (microsecond cursor)            | 03 §13.6                                                                               |
| Idempotency keys, commands vs queries                | [ADR-0016](../adr/0016-idempotency-keys-for-stock-changes.md), 04 §12                  |
| Reconciliation                                       | 07 §3.6                                                                                |

---

## 5. Why this design & how it scales

- **One posting function**: every stock rule lives in one place, tested once. Phase 5's
  receipt is ~10 lines that build a movement.
- **The database guards the invariants** (trigger, CHECKs, composite FKs, unique balance key),
  while the code gives readable errors first. A future bug can produce an error, never wrong stock.
- **Pessimistic locks in a fixed order** instead of optimistic retries: stock rows are hot and
  contended, so waiting a few ms is simpler and fairer than retry loops.
- **Exactly-once over flaky Wi-Fi** comes from the idempotency key completed in the same transaction.
- **At 1,000 clients**: tenants never block each other (row-level locks); the ledger gets monthly
  partitions; balances stay small; reconcile becomes incremental; expired idempotency keys are
  purged nightly; lots/expiry extend the balance key ([07 §3.7](../handbook/07-wms-domain.md#37-at-1000-clients)).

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

Open http://localhost:5173 and sign in as `manager@acme.example.com`:

1. **Inventory → Stock**: SKU-200 in A-01-03 (40) and A-01-04 (12), SKU-300 in B-01-01 (25).
2. Row A-01-03 → **Move** → To bin: type `loc:a-01-02` + Enter → Quantity **50** → Move: the
   error "Only 40 SKU-200 in A-01-03; can't remove 50" appears under Quantity. Change to **5** →
   Move: the list shows A-01-02 = 5, A-01-03 = 35.
3. Row A-01-02 → **Adjust** → Remove, 2, reason Damaged, note → A-01-02 = 3.
4. **Ledger**: the full story with running balances, reasons, notes and names.
5. **Scan** → `SKU-200` → the result lists the three bins and quantities.
6. **Master data → Locations** → deactivate A-01-02 → refused: "still holds 3 unit(s)".
7. Sign in as `viewer@…` → Stock and Ledger visible, no Move/Adjust.
8. As admin, `GET /api/v1/inventory/reconcile` (Postman) → `"ok": true`.

```powershell
pnpm check
```

### Results on 2026-12-28

- Tests: shared **8**, web **14**, API **113** (21 new); all inventory tests passed on the
  first run, including the concurrency ones. Typecheck and lint clean; `pnpm build` ok
  (stock, ledger and scan pages are separate lazy chunks).
- `wms_dev`: 5 migrations recorded; `db:seed` posted the opening stock (3 ledger rows); master
  data unchanged; your users untouched.
- Browser (throwaway stack on :3001/:5174 against `wms_test`, secrets deleted afterwards): steps
  1–5 and 7 above passed. Console: only the intentional 422 and the pre-sign-in 401.

---

## 7. Common mistakes & debugging

| Symptom                                                        | Cause / fix                                                                                                 |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 400 `IDEMPOTENCY_KEY_REQUIRED` from Postman                    | Add header `Idempotency-Key: {{$guid}}` to every stock POST                                                 |
| 422 `IDEMPOTENCY_KEY_REUSED`                                   | Same key, different body: generate a new key per action (Postman: `{{$guid}}`, not a fixed value)           |
| Second identical request returns 201 but stock didn't move     | Working as designed: `Idempotent-Replayed: true` means it was a replay                                      |
| `inventory_transactions is append-only: UPDATE is not allowed` | You tried to fix history. Post a compensating ADJUSTMENT instead                                            |
| 422 "is a ZONE: stock can only be held in a BIN"               | Choose a bin; zones/aisles only organise the tree                                                           |
| 422 `IN_USE` deactivating a bin/item                           | Move or adjust its stock to 0 first                                                                         |
| Reconcile `ok: false`                                          | Something wrote balances without `postMovement()` (or edited the DB by hand). Find it; fix with adjustments |
| `deadlock detected` (40P01) in a new feature                   | It locked inventory rows in a different order. Always go through `postMovement()`                           |
| Web build: `"X" is not exported by packages/shared/dist`       | The web build reads compiled shared code: run `pnpm build` at the root (builds shared first)                |

---

## 8. Self-check questions

1. Why keep both a ledger and a balances table? What would break with only one of them?
2. A move is two rows. What does `SUM(qty_delta)` over one movement equal, and why is that useful?
3. Walk through two operators taking 6 from a bin holding 10, at the same moment. Where does
   the second one wait, and what does it see after waiting?
4. Why does `postMovement()` sort its lines before locking? Draw the deadlock it prevents.
5. Why `FOR SHARE` on the bin but `FOR UPDATE` on the balance?
6. The Wi-Fi drops after the server committed a move. The app retries. Trace the retry.
7. Why must the idempotency key be completed **inside** the business transaction?
8. Why may an operator move stock but not adjust it?
9. Why does the opening-stock seed run only when the ledger is empty, while master data is
   upserted every time?
10. Why does the ledger cursor carry `created_at` as text instead of a JavaScript `Date`?

---

## 9. What's next

**Phase 5 — Inbound**: ASNs (advance shipping notices) from suppliers, truck check-in at a
dock door, receiving good and damaged quantities (damaged → QUARANTINE) as `RECEIPT`
movements, discrepancy report, and putaway tasks that suggest the home bin and post `MOVE`s,
all through `postMovement()` with idempotency keys.
