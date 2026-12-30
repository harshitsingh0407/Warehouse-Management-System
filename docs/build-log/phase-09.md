# Phase 9 — Dashboard: KPIs, movements chart, demo history

- **Date:** 2026-12-28
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16 on port 5435)
- **Commits:** none yet (by decision)

---

## 1. Goal

Every screen so far answers "what do I do next?". A manager, and the client watching the demo,
first asks **"how is the warehouse doing?"**. Phase 9 gives managers, admins and viewers a
landing page that answers that:

- **stock**: units on hand (and reserved), items in stock, storage-bin occupancy, quarantine;
- **inventory accuracy** from closed counts of the last 30 days;
- **open work** per task type, how old the oldest waiting task is, tasks waiting over 4 hours;
- **inbound and outbound pipelines**: ASNs and orders by status, trucks expected today, units
  received / shipped today, damaged units, orders due today or late;
- **units moved per day** for 14 days, stacked by movement type;
- **needs attention**: the few things a manager should act on, each a link.

Decisions approved in the plan: **A** hand-made SVG chart, no library; **B** poll every 30 s, no
server push; **C** seed 14 days of demo history (`--no-history` skips it); **D** live queries now
plus a script to measure them at volume; **E** managers, admins and viewers land on `/`,
operators on `/ops`; the permission list moves to a new "My account" page.

---

## 2. What changed

### `packages/shared`

| File               | Change                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `src/dashboard.ts` | **New.** Window constants (14 / 30 / 7 days, 4 h), `DashboardQuerySchema`, section schemas, `DashboardSchema` (sections optional) |
| `src/index.ts`     | Exports it                                                                                                                        |

### `apps/api`

| Path                                        | Purpose                                                                                                                                                                            |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modules/dashboard/dashboard.repository.ts` | **New.** Plain SQL per section; `dayWindows()` (today and window starts in the warehouse time zone); stock and movements queries exported for `EXPLAIN`                            |
| `modules/dashboard/dashboard.service.ts`    | **New.** Picks the warehouse, `visibleSections(perms)`, runs every section in one `REPEATABLE READ, READ ONLY` transaction; `fillMovementDays`, `accuracyPercent`                  |
| `modules/dashboard/dashboard.routes.ts`     | **New.** `GET /dashboard` with `requireAnyPermission(4 × :read)`, `Cache-Control: private, max-age=10`                                                                             |
| `app.ts`                                    | Mounts `/api/v1/dashboard` with the injectable clock `now`                                                                                                                         |
| `modules/inventory/inventory.posting.ts`    | `MovementInput.occurredAt?` back-dates the ledger row (seeds and tests only)                                                                                                       |
| `db/seed/history-seed.ts`                   | **New.** 14 days of demo history: receipts → putaway, picks → shipments, a quiet weekend, two closed counts (CC-0001, CC-0002, one variance of −1); runs once (`HIST-` references) |
| `db/seed/opening-stock-seed.ts`             | Optional `occurredAt` so opening stock sits before the history                                                                                                                     |
| `cli/seed.ts`, `cli/reset.ts`               | Run the history seed; `--no-history` flag                                                                                                                                          |
| `cli/seed-volume.ts`                        | **New.** `pnpm db:seed:volume`: separate `VOLUME` tenant, 5,000 bins, 500 items, 200,000 movements; timings and `EXPLAIN`                                                          |
| `package.json` (api and root)               | Script `db:seed:volume`                                                                                                                                                            |
| tests                                       | **New:** `dashboard.int.test.ts` (7), `dashboard.test.ts` (3); `seed.int.test.ts` +1 (history)                                                                                     |

No migration. No new dependency.

### `apps/web`

| Path                                            | Purpose                                                                                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `features/dashboard/dashboard-page.tsx`         | **New.** Header (warehouse, date, time zone, "Updated … ago", Refresh, offline note), warehouse picker, KPI tiles, Needs attention, Open work, Inbound / Outbound, chart |
| `features/dashboard/dashboard-parts.tsx`        | **New.** `KpiTile`, `Panel`, `StatusRow`, `Figure`                                                                                                                       |
| `features/dashboard/movements-chart.tsx`        | **New.** SVG stacked columns, legend, grid, focusable hit areas, tooltip, Show table                                                                                     |
| `features/dashboard/dashboard-math.ts` (+ test) | **New.** `niceScale`, `formatTick`, `formatDuration`, `formatDay` (UTC), `attentionItems`, series colours                                                                |
| `features/dashboard/api.ts`                     | **New.** `useDashboard(warehouseId)`: 30 s refetch, keep previous data                                                                                                   |
| `features/account/account-page.tsx`             | **New.** "My account": who you are, your permissions (moved from the old home page)                                                                                      |
| `features/home/`                                | **Removed** (replaced by the dashboard)                                                                                                                                  |
| `app/router.tsx`, `app/root-layout.tsx`         | `/` lazy-loads the dashboard; `/account`; nav "Dashboard"; header name links to My account                                                                               |
| `features/tasks/tasks-page.tsx`, `tasks/api.ts` | `?type=` filter (chip "Type"); finished work also invalidates `['dashboard']`                                                                                            |

### Docs

ADR [0026](../adr/0026-dashboard-live-aggregates-one-snapshot.md) and
[0027](../adr/0027-hand-made-svg-chart.md); handbook
[03 §17](../handbook/03-database.md#17-phase-9-patterns-aggregates-one-snapshot-time-zones-explain),
[04 §17](../handbook/04-backend.md#17-the-dashboard-endpoint-sections-that-follow-permissions-phase-9),
[06 §15](../handbook/06-frontend.md#15-the-dashboard-one-query-tiles-an-svg-chart-phase-9),
[07 §7](../handbook/07-wms-domain.md#7-warehouse-kpis-on-the-dashboard-phase-9),
[11 §6](../handbook/11-scaling.md#6-measured-the-dashboard-at-200000-movements); glossary,
architecture, conventions, demo script ("Opening: the dashboard", live count now CC-0003),
READMEs, CHANGELOG.

---

## 3. Data flow walkthrough — a manager opens the dashboard

```mermaid
sequenceDiagram
  participant B as DashboardPage (browser)
  participant Q as TanStack Query
  participant R as dashboard.routes
  participant S as dashboard.service
  participant D as PostgreSQL
  B->>Q: useDashboard(warehouseId?)
  Q->>R: GET /api/v1/dashboard?warehouseId=…  (Bearer token)
  R->>R: requireAuth → requireAnyPermission(inventory/inbound/outbound/counts:read) → validate
  R->>S: summary(ctx, query)
  S->>D: list the org's warehouses → pick one (or 404 if not ours)
  S->>S: visibleSections(ctx.permissions)
  S->>D: BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY
  S->>D: dayWindows(now, tz) → today, todayStart, 14/30/7-day starts
  S->>D: stock · accuracy · work · inbound · outbound · movements (one after another)
  S->>D: COMMIT
  S-->>R: {generatedAt, warehouses, warehouse, today, sections…}
  R-->>Q: 200 + Cache-Control: private, max-age=10
  Q-->>B: tiles, attention items, chart
  loop every 30 s, and after the user's own task work
    Q->>R: GET /api/v1/dashboard (same key)
  end
```

Where each number comes from:

| Tile / panel        | Source tables                                                   |
| ------------------- | --------------------------------------------------------------- |
| Stock tiles         | `inventory_balances` ⋈ `locations`                              |
| Inventory accuracy  | `counts` (CLOSED, 30 days), `tasks` (DONE COUNT), `count_lines` |
| Open work           | `tasks`                                                         |
| Inbound             | `asns`, `receipt_lines`                                         |
| Outbound            | `orders`, `inventory_transactions` (SHIP today)                 |
| Units moved per day | `inventory_transactions` (14 days, by local day and type)       |

---

## 4. Key concepts introduced

| Concept                                               | Where to read      |
| ----------------------------------------------------- | ------------------ |
| `count(*) FILTER (WHERE …)`, `::int` for bigint       | 03 §17.1           |
| One snapshot: `REPEATABLE READ, READ ONLY`            | 03 §17.2, ADR-0026 |
| "Today" per warehouse: `AT TIME ZONE`, injected clock | 03 §17.3           |
| Reading `EXPLAIN (ANALYZE, BUFFERS)`                  | 03 §17.4           |
| Sections that follow permissions; absent vs null      | 04 §17             |
| Polling, `keepPreviousData`, invalidation             | 06 §15.1           |
| An accessible SVG chart (hit areas, table view)       | 06 §15.3, ADR-0027 |
| Location accuracy, occupancy, dock-to-stock           | 07 §7              |
| Measure first: volume seed, the scale path            | 11 §6              |

---

## 5. Why this design & how it scales

- **One request, one moment.** Six sections in one read-only snapshot: the tiles can't contradict
  each other, and one round trip serves the whole page.
- **Plain SQL for reporting.** `FILTER`, CTEs and time-zone arithmetic read naturally in SQL; a
  query builder would hide them. Every query still filters by `org_id`.
- **Permissions shape the response, not just the UI.** A section a role can't read is not sent.
- **No chart library.** One chart didn't justify 50–250 kB and a dependency tree; the dashboard
  chunk is 19 kB (ADR-0027).
- **Demo history is generated, and says so.** An empty chart tells no story; invented data passed
  off as real would be dishonest. The seed note reads "Demo history (generated by the seed)", all
  references start with `HIST-`, and the demo script says what to tell the client.
- **Deviation from the plan:** none in scope. Small extras: the tasks page gained a `?type=`
  filter (so "Open work → Count" lands on counts), and the account page shows the user's
  organization and role.
- **At 1,000 clients:** measured, not guessed (§6). The stock tiles are the slowest part because
  they sum every balance row; the path is a totals table updated by `postMovement`, then a
  per-tenant 10 s cache, then nightly rollups for past days, then a read replica (ADR-0026,
  handbook 11 §6). The response shape stays the same at each step, so the screen never changes.

---

## 6. How to run & verify

Rebuild the demo data so it includes the history (this **wipes** the dev database and seeds it
again):

```powershell
pnpm db:reset
```

```powershell
pnpm dev
```

Open http://localhost:5173 and sign in as `manager@acme.example.com`:

1. You land on **Dashboard**: 77 units on hand, 2 items, storage bins 3 / 6, accuracy 83.3 %
   ("5 of 6 bins exact, last 30 days · 1 unit corrected").
2. **Units moved, last 14 days**: bars on most days, an empty weekend, today empty. Hover a bar
   (or press Tab until one is focused) → tooltip. **Show table** → the same numbers as a table.
3. Click **Inventory accuracy** → closed counts CC-0001 and CC-0002.
4. **Open work → Count** → the task list with a "Type: Count" chip.
5. Click your **name** in the header → My account with your permissions.
6. Receive ASN-1001 (main flow rows 2–4) in another tab → press **Refresh** (or wait 30 s): units
   on hand and today's Received bar go up.
7. Sign in as `viewer@…`: accuracy without "unit corrected". As `operator@…`: you land on `/ops`.

Measure query speed on a disposable database (never on data you care about; it refuses
production and any database not named `…_dev`, `…_test` or `…_local`):

```powershell
pnpm db:seed:volume
```

It prints the volume created, the dashboard timings (5 runs), each section's best of 3, and two
`EXPLAIN` plans. Running it twice is refused (the `VOLUME` tenant already exists); `pnpm db:reset`
removes it.

```powershell
pnpm check
```

### Results on 2026-12-28

**Automated checks** (`pnpm check`: format, lint, typecheck, tests):

| Package       | Tests | Notes                                                                               |
| ------------- | ----- | ----------------------------------------------------------------------------------- |
| `@wms/shared` | 28    | unchanged                                                                           |
| `@wms/web`    | 36    | +7: scale and ticks, durations, `formatDay` across zones, attention order and links |
| `@wms/api`    | 176   | +11: dashboard (7 integration, 3 unit), seed history (1)                            |

The dashboard integration tests cover: a new organization (no warehouse, no sections); stock
figures; a fixed clock at 20:00 UTC with the warehouse in Asia/Kolkata (today is already the next
day; a movement at 18:00 UTC counts on the previous day, one at 19:00 UTC today); open work with a
task back-dated 5 h (stale); inbound and outbound figures; accuracy 100 % → 75 % after a variance,
units null for the viewer; warehouse picker order, `?warehouseId=`, another tenant's warehouse
→ 404, a malformed id → 400.

**Build** (`pnpm build`): main bundle 568 kB (176 kB gzipped), 5 kB smaller than Phase 8 (the old
home page left the main chunk). The dashboard is its own lazy chunk: 19 kB (6.6 kB gzipped),
chart included.

**Volume measurement** (`wms_test`, 5,000 bins, 500 items, 200,000 ledger rows, ~192,000 balance
rows; created in ~21 s):

| Measure                              | Result                       |
| ------------------------------------ | ---------------------------- |
| Whole dashboard (5 runs)             | median ~310 ms, best ~290 ms |
| Stock tiles                          | ~230 ms                      |
| Movements per day                    | ~50 ms                       |
| Accuracy / work / inbound / outbound | 1–4 ms each                  |

Plans: movements use a Bitmap Index Scan on `inventory_tx_org_created_idx` (30,588 rows of
200,000). The stock query reads all ~192,000 balance rows (~216,000 buffer hits). Replacing
`count(DISTINCT …)` with a `GROUP BY` was tried and gave no real gain (227 vs 234 ms), so it was
reverted; the fix at scale is not summing at read time (handbook 11 §6).

**Browser walkthrough** (throwaway test database with the demo history, desktop size):

| Step                                                                                                             | Result |
| ---------------------------------------------------------------------------------------------------------------- | ------ |
| Manager signs in → lands on `/` Dashboard, "Main Distribution Center · Mon, 28 Dec 2026 · times in Asia/Kolkata" | ✅     |
| Tiles: 77 units (0 reserved), 2 items, 3 / 6 bins (50 %), accuracy 83.3 %, 5 of 6 bins                           | ✅     |
| Needs attention: "Nothing waiting for a decision"; Open work all zero                                            | ✅     |
| Inbound Open 1 (ASN-1001), Outbound Open 1 (SO-5001), today's figures 0                                          | ✅     |
| Chart: 14 days, weekend 19–20 Dec empty, adjustment of 1 on 23 Dec, today empty                                  | ✅     |
| Hover Mon 21 Dec → tooltip Received 10, Picked 20, Shipped 20, Moved 10, Total 60                                | ✅     |
| Show table → 14 rows, same numbers, "today" marked                                                               | ✅     |
| `/tasks?type=COUNT` → "Type: Count" chip with remove button                                                      | ✅     |
| `/counts?status=CLOSED` → CC-0002 and CC-0001, 3 / 3 bins each, Closed                                           | ✅     |
| Header name → My account with 16 permissions                                                                     | ✅     |
| Viewer → accuracy "5 of 6 bins exact, last 30 days" (no units)                                                   | ✅     |
| Operator → lands on `/ops`                                                                                       | ✅     |
| Console: no errors after sign-in (one 401 before sign-in is the normal session probe)                            | ✅     |

**Found and fixed during the walkthrough:** the accuracy subtitle said "1 units corrected"; it now
says "1 unit" / "N units".

**Not walked through in the browser:** a live receive updating the open dashboard (covered by the
invalidation code and the integration tests; try step 6 above), and the warehouse picker (the demo
has one warehouse; the picker is covered by an integration test with two).

---

## 7. Common mistakes & debugging

| Symptom                                              | Cause / fix                                                                                                      |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Chart empty, accuracy "No counts closed…"            | Database seeded before Phase 9 or with `--no-history`. Run `pnpm db:reset`                                       |
| A count number in the demo script is CC-0001 for you | Same: without history your first count is CC-0001; with history it is CC-0003                                    |
| Movements look one day off                           | Days are the **warehouse's** calendar (`timezone` on the warehouse), not your laptop's                           |
| Dashboard numbers don't change after work            | Work done in another browser shows within 30 s (or press Refresh); this browser's own task work shows at once    |
| "Units on hand" includes damaged goods               | By design: it is everything on hand, quarantine included; quarantine is shown separately under attention         |
| Every dashboard call returns 500 in a new query      | Check the SQL: a misplaced `::int` cast was the Phase 9 bug. Read the API log (`err` field) — tests log silently |
| A count comes back as `"3"` (a string)               | `count(*)` is `bigint`; cast it with `::int` in SQL                                                              |
| `db:seed:volume` refuses to run                      | Production, a database name not ending in `_dev` / `_test` / `_local`, or the `VOLUME` tenant already exists     |
| Viewer sees accuracy units                           | They shouldn't: the service nulls them without `counts:approve`. Check the role's permissions                    |

---

## 8. Self-check questions

1. Why does the dashboard run all its queries in one `REPEATABLE READ` transaction? What could
   go wrong with the default `READ COMMITTED`?
2. What does `count(*) FILTER (WHERE status = 'OPEN')` do, and why cast it to `::int`?
3. At 20:00 UTC on 10 March, what is "today" for a warehouse in Asia/Kolkata? How does the SQL
   find out?
4. Why is the clock passed into `createDashboardService` instead of calling `new Date()` inside?
5. A role lacks `inbound:read`. What does its dashboard response contain, and why is an absent
   section better than zeros?
6. Why does the movements chart count only the incoming leg of a MOVE?
7. Why is the stock tile slow at 200,000 movements even though it uses an index? Name two fixes.
8. Why does the chart have invisible full-height rectangles, and why a "Show table" button?
9. Why are dates formatted in UTC in the browser?
10. How do you tell a client that the 14-day history is generated, and why does it matter?

---

## 9. What's next

**Phase 10 — Hardening**: security review (headers, rate limits, dependency audit), a load test of
the main flows, an accessibility pass, and the error paths (what each screen shows when the API
is down, slow or returns an unexpected error).
