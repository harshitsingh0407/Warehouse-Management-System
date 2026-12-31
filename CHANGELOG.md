# Changelog

All notable changes to this project are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: [SemVer](https://semver.org).

## [Unreleased]

### Added

- **Organization onboarding and member management** (ADR-0032, handbook 05 §12):
  - CLI `pnpm org:create` creates an organization and its first admin in one transaction. It
    prints a random temporary password once, stores only its argon2 hash, and records the audit
    entry `org.created`.
  - Break-glass CLI `pnpm org:reset-admin` gives an active admin a new temporary password and
    ends their sessions. `:prod` variants of both run from `dist/`.
  - **Members** page for admins: Add member (any role, one-time password dialog with Copy),
    change role, reset password, deactivate / reactivate.
  - Guards: last-admin protection (row locks, so two admins demoting each other can't leave
    zero); no actions on your own row; a password can't be reset for an account that also
    belongs to another organization; one email per person across all organizations (409
    `EMAIL_TAKEN`, shown under the field). Deactivation applies to one organization's membership
    and ends that organization's sessions.
  - Forced first-sign-in password change, enforced by the API: the access token carries `pwc`
    and every route except `/auth/me` and `/auth/change-password` answers 403
    `PASSWORD_CHANGE_REQUIRED`. The web app shows only **Set your new password** until it is
    done.
  - `POST /api/v1/auth/change-password` and a **Change password** page (linked from the
    Security card on My account). A change ends every other session.
  - Shared NIST-style password policy (`packages/shared/src/password-policy.ts`): 12–128
    characters, common-password blocklist, must not contain the email name.
  - Migration `0008_user_onboarding`: `users.must_change_password`,
    `users.password_changed_at`, `memberships.is_active`, plus a partial index on active
    admins.
  - Every change is audited without the password; logs redact password fields.
  - Tests: `org.int.test.ts` (API, race, CLI functions), `password-policy.test.ts`,
    `temp-password.test.ts`.

- `END_TO_END_WALKTHROUGH.md`: a manual UI walkthrough of every feature, playing all four roles,
  on a new Blinkit warehouse in Raebareli (warehouse, zones, aisles and bins; supplier, customer
  and SKUs; ASN, check-in, receiving with damage, putaway, stock, ledger, write-off, blind cycle
  count; order, allocation, picking, packing slip, dispatch; dashboard, audit log, viewer). Exact
  labels, sample data and expected results come from the code, and the scenario was run against
  the API. Lists what the system does not do (user sign-up, packing station, delivery
  confirmation). Linked from the README.

- `docs/local-setup.md`: step-by-step local setup without Docker, from a clean computer to the
  running app with demo data (Git, Node and pnpm via Corepack, PostgreSQL user and database,
  `apps/api/.env`, migrate, seed, run), with a troubleshooting table. Linked from the README.

### Changed

- My account page redesigned for every role (no API change; data from the session). Profile
  card: initials avatar, name, email, role, organization and code, user ID, copy buttons for
  email and ID, Sign out. Role card with "Compare roles": Viewer → Operator → Manager → Admin
  with permission counts; picking another role previews its access (display only, your access
  is unchanged). Three figures: permissions held, areas you can open, areas you can change.
  Shortcuts filtered by permission. Permissions grouped into six areas (Inbound, Outbound,
  Inventory, Cycle counts, Master data, People & audit), each with an access level (No access,
  View only, Hands-on, Can manage, Full access), a progress bar and every permission in plain
  words with ✓ or 🔒; filter All / Allowed / Not allowed; optional technical names. New
  `features/account/permission-catalog.ts` with a test that fails if a permission has no
  plain-language entry.

- Phase 10a — UI refresh (ADR-0031); looks only, no content or behaviour changed. Left sidebar
  in four groups (Overview, Operations, Inventory, Admin) with icons, the user card and Sign out;
  on screens under 1024 px a ☰ top bar opens the same menu as a drawer (the old top bar wrapped
  and ran off phones). One accent colour: primary buttons, the current menu item, links and focus
  in blue; secondary actions white, table row actions quieter. Status badges with a coloured dot.
  Rounded cards with a soft shadow, roomier tables with a sticky header on wide screens, rounded
  inputs, dialogs with a light backdrop. Dashboard KPI tiles with icon chips; "Needs attention"
  edged amber when it lists something. Centred sign-in card with the WMS mark. Operator view:
  blue Next task. New `PageHeader` and `SidebarNav` components; system font stack. No new
  dependencies. Main chunk 181 → 202 kB gzipped (drawer and sidebar icons load with the shell).
  Fixed on the way: the tab title stayed "WMS" after signing in (the two shells now have
  distinct `key`s).

### Added

- Phase 10 — hardening. **Security:** per-user rate limit after authentication
  (`USER_RATE_LIMIT_PER_MINUTE` 300) and a higher per-IP limit (1200); sign-in limited per IP as
  well as per IP + email (`LOGIN_IP_RATE_LIMIT_PER_15_MIN` 30); argon2 behind a concurrency gate
  (`PASSWORD_CHECK_CONCURRENCY` 4, `PASSWORD_CHECK_QUEUE` 50, 503 when full) (ADR-0028). Strict
  security headers and CSP for the web app, shared by `vite preview` and nginx, hidden source
  maps. Guard markers and a test that every route is guarded; a tenant-isolation sweep test.
  Security-review fixes: blind-count bypass via Stock/Ledger (M1), password spraying (M2),
  cross-user idempotency replay (M3), receipt voids limited to the receiver or a supervisor (L2),
  max 5 tasks in progress per person (L3), `22003` → 422 `NUMBER_OUT_OF_RANGE` (L4), SQL
  parameters redacted from error logs (L5); deactivated organizations rejected by `/auth/me`.
  CI `security` job: secret scan (files + history), licence allow-list, `pnpm audit`.
  **Errors:** timeouts, deadlocks, serialization failures and an unreachable database answer
  503 + `Retry-After` (`DATABASE_TIMEOUT`, `TRANSIENT_CONFLICT`, `SERVICE_UNAVAILABLE`) and are
  logged at warn (ADR-0029). Web: `ErrorPanel` with plain-language titles, Try again only when
  it helps and a copyable reference id on every page; retries obey `Retry-After`; a connection
  banner that probes and refreshes; route error page with "new version available" for failed
  chunks; browser error reports to the new `POST /api/v1/client-errors` (logged, rate-limited).
  **Accessibility:** page titles from the `<h1>`, focus moves to the heading after navigation,
  skip link, `<main id="main">`, contrast fixes in seven places. **Audit log:** `GET /api/v1/audit`
  (`audit:read`, filters, keyset paging) and an Audit log page. **Tests:** Playwright + axe E2E
  suite (demo flow, accessibility per role, keyboard, error states; 15 tests; Edge locally,
  Chromium in CI) (ADR-0030); Postman collection run by Postman CLI (19 requests, 89 assertions);
  `pnpm load-test` (read, write, last-units race, login burst); CI `e2e` job. Tests: 38 API (214
  total), 20 web (56 total). Dev dependencies: `@playwright/test`, `@axe-core/playwright`.
- ADR-0028, ADR-0029, ADR-0030; handbook 04 §18, 05 §10, 06 §16–17, 08 §8, 11 §7; build log for
  Phase 10.
- Phase 9 — dashboard: `GET /api/v1/dashboard?warehouseId=` builds every section in one
  `REPEATABLE READ, READ ONLY` snapshot (ADR-0026): stock (units on hand / reserved, SKUs in
  stock, storage-bin occupancy, quarantine units and bin), inventory accuracy over 30 days of
  closed counts (variance units only with `counts:approve`), open work per type (open, in
  progress, oldest, waiting over 4 h), inbound (ASNs by status, trucks expected today, units
  received today, damaged units in 7 days), outbound (orders by status, shipped today, due today
  or late) and units moved per day for 14 days. Sections follow read permissions; "today" and
  windows use the warehouse time zone and the injectable clock; `Cache-Control: private,
max-age=10`. New shared `dashboard.ts` schemas. Web: Dashboard page at `/` (KPI tiles that link
  to their detail, Needs attention, Open work, Inbound / Outbound panels, warehouse picker when
  there are several, "Updated … ago", 30 s polling, offline note) with a hand-made SVG stacked bar
  chart, tooltip, keyboard focus and table view (ADR-0027); My account page (`/account`).
  Seed: 14 days of demo history (`HIST-` references, closed counts CC-0001 / CC-0002; skip with
  `--no-history`); `postMovement` accepts `occurredAt` (seeds and tests only). Measuring tool
  `pnpm db:seed:volume` (5,000 bins, 500 items, 200,000 movements in a separate tenant on a
  disposable database; timings + `EXPLAIN`). Tests: 11 API (176 total), 7 web (36 total).
- ADR-0026, ADR-0027; handbook 03 §17, 04 §17, 06 §15, 07 §7, 11 §6; build log for Phase 9.
- Phase 8 — operator view: `/ops` shell for phones (own layout, no desktop nav, online dot,
  offline bar) with a one-button home ("Next task" / "Continue", type chips with waiting counts)
  and the existing put-away / pick / count screens at `/ops/tasks/:id`. New
  `GET /tasks/summary` (open / in progress / mine per workable type + my task in progress; one
  `GROUP BY … FILTER`). Camera QR scanning in every scan field: `BarcodeDetector` when present,
  else lazy-loaded jsQR, only in a secure context (ADR-0024). Scan beeps / vibration with
  wrong-bin detection (`RecordPicker.expectedId`), hidden soft keyboard on touch devices
  (`inputMode="none"` + keyboard toggle), Screen Wake Lock during a task. Task drafts (scans,
  counted lines, Idempotency-Key) in sessionStorage and "waiting for connection" for paused
  mutations (ADR-0025). Web app manifest + icon (Add to Home Screen opens `/ops`). Operators land
  on `/ops` after sign-in; "Operator view" link in the nav and on the home page. Dependency:
  `jsqr` 1.4.0. Tests: 4 API (165 total), 15 web (29 total).
- ADR-0024, ADR-0025; handbook 04 §16, 06 §14; build log for Phase 8.
- Phase 7 — cycle counts: counts with a shared state machine (COUNTING → REVIEW → CLOSED,
  REVIEW → COUNTING on recount, CANCELLED), numbered CC-0001… per organization from the new
  `org_sequences` counter table (ADR-0023); one blind COUNT task per bin in the normal work queue;
  expected quantity snapshotted under row locks when the bin is submitted; review with variance
  and "recount suggested" (≥ 5 units, > 10 % or unexpected item); recount keeps earlier attempts
  as SUPERSEDED; approval re-checks every bin (422 `COUNT_STALE`), forbids approving your own
  count (403 `SELF_APPROVAL`), refuses counts below reserved stock naming the orders, and posts
  one ADJUSTMENT per bin with a variance (reason `COUNT_VARIANCE`) (ADR-0022). One open count per
  bin (422 `BIN_ALREADY_IN_COUNT`, per-org advisory lock); STORAGE and QUARANTINE bins only.
  Tables `counts`, `count_lines`, `org_sequences`; permission `counts:read`; endpoints under
  `/counts`. Web: Counts list / detail (recount, approve, cancel, earlier attempts), New count
  dialog, blind count task screen, Count link on the stock page. 14 new API tests incl. parallel
  last bins and parallel creates (161 total).
- ADR-0022, ADR-0023; handbook 03 §16, 04 §15, 06 §13, 07 §6; build log for Phase 7.
- Phase 6 — outbound: sales orders with a shared state machine (OPEN → ALLOCATED /
  PARTIALLY_ALLOCATED → PICKING → PICKED → SHIPPED, or CANCELLED before picking); allocation as
  reservations on `inventory_balances.allocated` via the new `reserveStock()`, home bin first then
  path order, STORAGE bins only, partial allocation and "allocate again" (ADR-0020); release
  creates PICK tasks (bin → first STAGING bin); pick completion requires scanning bin and item
  (422 `WRONG_LOCATION` / `WRONG_ITEM`) and posts a PICK movement that moves the reservation with
  the stock; `POST /tasks/next` work queue with `FOR UPDATE SKIP LOCKED`; ship with carrier and
  tracking number (SHIP movement, one shipment per order); packing slip read model
  (ADR-0021). Tables `orders`, `order_lines`, `allocations`, `shipments`; `tasks` gains
  `order_id`, `allocation_id` and a per-type CHECK. Permissions `outbound:read`,
  `outbound:manage` (`outbound:fulfil` already existed); error codes `ORDER_INVALID_STATE`,
  `NOTHING_TO_ALLOCATE`, `WRONG_LOCATION`, `WRONG_ITEM`; demo order SO-5001 in the seed. Web:
  Outbound list / detail (allocate, release, cancel, ship dialog), printable packing slip, PICK
  task screen with two scans, "Next task" on the task list and after each pick. 15 new API tests
  incl. three orders racing for 5 units and four pickers claiming at once (147 total).
- ADR-0020, ADR-0021; handbook 03 §15, 04 §14, 06 §12, 07 §5; build log for Phase 6.
- Phase 5 — inbound: ASNs with an explicit state machine (OPEN → ARRIVED → RECEIVING →
  RECEIVED → CLOSED, or CANCELLED), check-in on the ASN (carrier, trailer, dock bin), receipts as
  RECEIPT movements linked by `movement_id` (GOOD → dock, DAMAGED → quarantine), over/short/damaged
  flags, void by reverse posting, discrepancy report, completion creating PUTAWAY tasks
  (ADR-0018). Generic `tasks` table with claim / release / complete, home-bin suggestion,
  required override reason (audited), ASN closed automatically by the last task (ADR-0019).
  Endpoints under `/asns` and `/tasks`; permissions `inbound:read`, `inbound:manage`; six new
  error codes; demo ASN-1001 in the seed. Web: Inbound list/detail (check-in, receive panel,
  void, complete with preview, printable report), Tasks list and putaway task screen. 19 new API
  tests incl. concurrent receipts and racing last tasks.
- ADR-0018, ADR-0019; handbook 03 §14, 04 §13, 06 §11, 07 §4; build log for Phase 5.
- Phase 4 — inventory core: append-only `inventory_transactions` ledger (DB trigger) and
  `inventory_balances` (on hand / allocated, CHECK constraints); `postMovement()` as the single
  write path with BIN/active/warehouse/tenant rules, fixed lock order and 422
  `INSUFFICIENT_STOCK` (ADR-0017); `GET /inventory/balances`, `GET /inventory/transactions`,
  `POST /inventory/adjustments` (reason required), `POST /inventory/moves`,
  `GET /inventory/reconcile`; required `Idempotency-Key` on stock POSTs with replay, mismatch,
  in-progress and stale-claim handling (ADR-0016); permissions `inventory:move`,
  `inventory:reconcile`; demo opening stock. Web: Stock and Ledger screens, Adjust/Move dialogs
  with scan-or-type pickers, "stock here" on the scan page. 22 new tests incl. concurrency.
- ADR-0016, ADR-0017; handbook 03 §13, 04 §12, 07 §3; build log for Phase 4.
- Phase 3 — master data: warehouses, location tree (zone › aisle › rack › level › bin),
  items with barcodes and home bin, partners. Composite tenant FKs, optimistic concurrency
  with `version` (ADR-0013), keyset pagination (ADR-0014), field-level audit diffs; CSV
  import with dry run, savepoint per row and all-or-nothing commit (ADR-0015) plus
  templates; `GET /lookup` for scanned/typed codes (label prefixes, barcodes, typeahead);
  demo seed loaded from `seed-data/*.csv` through the importer. Web: shadcn-style UI kit,
  master-data list/edit screens, import dialog, "scan or enter" combobox, scan page, QR
  label sheet, lazy routes. 32 new API tests (113 total).
- Handbook 03 §12, 06 §8–10, 07 §1–2; build log for Phase 3; sample CSVs in `docs/samples/`.

- Phase 2 — schema, auth, RBAC: Drizzle schema (organizations, users, memberships,
  refresh_tokens, audit_log, idempotency_keys) with generated + hand-written SQL migrations
  (append-only audit trigger), migration runner with advisory lock, `db:migrate/seed/reset`
  scripts with safety guards; argon2id passwords, 15-min JWT access tokens, rotating refresh
  cookie with reuse detection, login rate limit per IP+email, logout, `/auth/me`;
  permission-based RBAC (ADR-0012) and token-scoped tenancy, `GET /org/members`; web login
  page (React Hook Form + shared schema), session restore, silent refresh with single-flight +
  Web Locks, protected routes. 81 tests including 16 real-database auth tests.
- Handbook chapters 03 and 05 in full, 06 §7; build log for Phase 2; ADR-0012.

### Changed

- Phase 9: managers, admins and viewers land on the dashboard; the old home page was removed (its
  permission list moved to My account; the header name links there); nav "Home" is now
  "Dashboard". The tasks page accepts `?type=` (filter chip). Finishing task work also refreshes
  the dashboard. The demo's live count is now CC-0003 (history uses CC-0001 / CC-0002).
- Phase 8: task screens split out of `task-page.tsx` into `pick-screen.tsx` and
  `putaway-screen.tsx`; `TaskView` renders one task in either shell; screens navigate through
  `TaskRoutesContext` / `useGoToNextTask()`. Put-away done screen gains "Next task". Shared
  Button / TextField / CodeInput get `ops:` touch sizes (new Tailwind variant). `CodeInput` gains
  camera and keyboard buttons; `RecordPicker` gains scan feedback. Network failures on Confirm
  now say a retry is safe. Fixed: the remove / change icon buttons in scan fields and the count
  list were nearly invisible (white ghost style on a light background). Fixed: after X on a
  scanned bin / item the scan field is focused again, so the next scanner read lands in it.
- Phase 7: `tasks` gains type COUNT and `count_id`; `item_id` and `qty` are nullable, guarded by
  `tasks_item_ck` (COUNT ⇔ neither). The task list LEFT JOINs items; the task service gains a
  `movingWork()` guard for put-away / pick, dispatches COUNT completion to `completeCount`, and
  checks `counts:perform` / `counts:approve` per type. `/tasks` any-of guards include
  `counts:read` / `counts:perform`. Web: Tasks page shows COUNT rows and a count filter; Tasks nav
  also for `counts:read`.
- Phase 6: `inventory.repository` `setOnHand` replaced by `setBalance` (on hand + allocated);
  `postMovement()` lines accept `allocatedDelta` and refuse to leave on hand below allocated.
  New `requireAnyPermission` middleware; `/tasks` routes use it and the task service checks the
  permission of each task's type. Web `RequirePermission` accepts a list ("any of"); Tasks nav
  and routes open with `inbound:read` or `outbound:read`. `loadAsn` and the task scan lookup run
  their queries sequentially on the transaction client (pg deprecation warning).
- Docs: `ASN_INVALID_STATE` is 422 (business rule), not 409 as ADR-0018, handbook 04 §13, 07 §4.2,
  06 §11, conventions and the Phase 5 build log said; the code was always 422.
- `IdParamsSchema` moved from `masterdata/common/resource-routes.ts` to `apps/api/src/lib/params.ts`;
  `commandTx()` (transaction + idempotency completion) extracted to `lib/command-tx.ts` and used by
  inventory, inbound and tasks; the missing Idempotency-Key message now covers workflow changes.
- Record picker on the web also picks partners (suppliers).
- Deactivating a bin or item that still holds stock is refused (422 `IN_USE`).
- `keyset`, `search` and `guards` helpers moved from `masterdata/common` to `apps/api/src/lib`.
- Any `AppError` can carry field `errors` (used by 409 duplicate and 422 import responses).

### Fixed

- Every log line now carries `requestId` (Phase 1 serializer dropped it); access lines
  include `userId`/`orgId`.
- Postgres constraint errors wrapped by the ORM are translated to 409 instead of 500.
- DB integration test read the wrong column of `SHOW server_version`.

### Added (earlier)

- Phase 1 — walking skeleton: `@wms/shared` (Zod error/health contracts), `@wms/api`
  (Express 5: Zod-validated config, pino structured logging with request ids and redaction,
  helmet/CORS/rate limiting, RFC 9457 problem+json error pipeline, Postgres pool, `/health/live`,
  `/health/ready`, `/api/v1/health`, graceful shutdown), `@wms/web` (React 19 + Vite + React
  Router + TanStack Query + Tailwind status page via the `/api` proxy), 32 tests, Dockerfiles
  for api/web, compose `api`/`web` services, GitHub Actions CI.
- Supply-chain policy (ADR-0011): explicit `allowBuilds`, release-age policy kept on.
- Handbook chapters 04, 06 (§1–6), 08, 09; build log for Phase 1.
- Phase 0 — repository foundation: pnpm workspace, strict TypeScript base config, ESLint
  (flat config) + Prettier, EditorConfig, Git attributes (LF), environment templates,
  `docker-compose.yml` (Postgres 16), VS Code recommendations.
- Documentation: architecture, 10 ADRs, conventions, glossary, demo script outline,
  handbook chapters 01–02 and 11 (others outlined), build log for Phase 0.
