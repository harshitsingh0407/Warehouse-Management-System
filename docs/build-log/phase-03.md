# Phase 3 — Master data, CSV import, scan lookup, QR labels

- **Date:** 2026-12-28
- **Machine:** company laptop (Windows 11, Node 23.6.1, pnpm 12.31.0, PostgreSQL 16 on port 5435)
- **Commits:** none yet (by decision)

---

## 1. Goal

Model the warehouse and what it stores, so Phase 4+ (stock, receiving, picking) has something
to point at:

- **warehouses**, a **location tree** (zone › aisle › rack › level › bin, with receiving /
  storage / staging / shipping / quarantine types), **items** with barcodes and a home bin,
  and **partners** (suppliers and customers);
- list, create, edit and deactivate through a REST API with permissions, tenant isolation,
  **keyset pagination**, **optimistic concurrency** and an audit trail;
- **CSV import** with preview (dry run) and all-or-nothing commit, used by the demo seed too;
- a **"scan or enter" lookup**, the input every workflow screen will use, and printable
  **QR labels**;
- the matching web screens on a small shadcn-style UI kit.

---

## 2. What changed

### `packages/shared` (contracts used by API **and** web)

| File                 | Purpose                                                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/pagination.ts`  | `ListQuerySchema` (`q`, `limit`, `cursor`, `isActive`), `listResponseSchema` → `{data, page:{limit,nextCursor}}`                                |
| `src/master-data.ts` | `CodeSchema` (trim + UPPER, no `/`), Warehouse/Location/Item/Partner schemas: `X`, `CreateX`, `UpdateX` (with `version`), list queries          |
| `src/lookup.ts`      | `LookupQuerySchema`, `LookupResponseSchema`, `parseScannedCode("loc:a-01-02")`, `labelPayload()`                                                |
| `src/imports.ts`     | Import resources, `IMPORT_COLUMNS` (API parses by them, web builds templates from them), `ImportReportSchema`, 5,000-row limit                  |
| `src/errors.ts`      | New codes: `STALE_VERSION`, `DUPLICATE_CODE`, `REFERENCE_NOT_FOUND`, `INVALID_HIERARCHY`, `IN_USE`, `UNSUPPORTED_MEDIA_TYPE`, `IMPORT_REJECTED` |

### `apps/api` — database

| File                              | Purpose                                                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `src/db/schema/master-data.ts`    | 5 tables; `version`, `is_active`; UNIQUE per code; **composite FKs** with `org_id`; CHECKs; `text_pattern_ops` path index |
| `drizzle/0002_master_data.sql`    | Generated migration (applied to `wms_test` by tests, to `wms_dev`)                                                        |
| `seed-data/*.csv`                 | Demo warehouse, 14 locations, 3 items, 2 partners                                                                         |
| `src/db/seed/master-data-seed.ts` | Loads the CSVs **through the import service** as the demo admin                                                           |
| `src/cli/seed.ts`, `reset.ts`     | Now also seed master data; `db:seed:prod` script added                                                                    |

### `apps/api` — module `src/modules/masterdata/`

| Path                                                                     | Purpose                                                                                                                                |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `common/keyset.ts`                                                       | Opaque cursor encode/decode (bad cursor → 400), `afterCursor()`, `toPage()` (limit+1 trick)                                            |
| `common/search.ts`                                                       | `escapeLike`, `containsAny` (ILIKE over code/name)                                                                                     |
| `common/diff.ts`                                                         | Field-level diff: only real changes are written, audited and bump `version`                                                            |
| `common/guards.ts`                                                       | `tenantOf`, `notFound`, `assertVersion` (409), `referenceNotFound`, `ruleViolation`, `duplicateError` (23505 → 409 on the right field) |
| `common/audit.ts`                                                        | `auditCreated` / `auditUpdated` (same transaction, `source: api                                                                        | import`) |
| `common/resource-routes.ts`                                              | One routes+controller factory: GET list, GET :id, POST (201 + Location), PATCH :id, with permissions                                   |
| `warehouses/`, `partners/`                                               | repository + service (ops reused by import)                                                                                            |
| `locations/`                                                             | + hierarchy rules (kind rank, same warehouse, active parent, `FOR SHARE` on parent), `IN_USE` on deactivate                            |
| `items/`                                                                 | + home bin must be an active BIN, barcodes unique per org (pre-check names the owner), barcode set replace                             |
| `lookup/`                                                                | `GET /lookup`: SKU, barcode, location, warehouse, partner; exact or prefix; label prefixes                                             |
| `import/csv.ts`, `importers.ts`, `import.service.ts`, `import.routes.ts` | csv-parse, header checks, per-resource upsert, savepoint per row, dry-run rollback, 422 on errors, template endpoint                   |
| `masterdata.module.ts`                                                   | Builds the services, returns routers; `app.ts` mounts each behind `authenticate`                                                       |

Also: `lib/errors.ts` — any `AppError` may carry field `errors` (not only 400), and
`error-handler.ts` always sends them. `test/integration.ts` gained `signIn()`.

### `apps/api` — tests (+32)

| File                                       | Covers                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `masterdata/masterdata.int.test.ts` (15)   | create/normalise/201+Location, duplicate → 409 on field, 400 field errors, version bump/stale/no-op + audit diff, RBAC, tenant 404s, cursor paging & bad cursor, hierarchy, cross-warehouse parent, cross-tenant warehouse, code per warehouse, IN_USE, **composite FK in the DB**, items/barcodes/home bin, partners |
| `masterdata/import-lookup.int.test.ts` (9) | dry run saves nothing, full hierarchy commit + audit, idempotent re-import, every row error collected + 422 + full rollback, 400/415/403, template, lookup prefix/barcode/SKU, typeahead, no match, wildcard escaping                                                                                                 |
| `masterdata/common/common.test.ts` (7)     | cursor round-trip & tampering, `toPage`, `diff`, `escapeLike`, CSV header/BOM/line numbers                                                                                                                                                                                                                            |
| `db/seed/seed.int.test.ts` (1)             | seed loads 1/14/3/2 records; second run changes nothing                                                                                                                                                                                                                                                               |

### `apps/web`

| Path                                                                      | Purpose                                                                                                |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `src/lib/utils.ts`, `components.json`                                     | `cn()`; shadcn configuration                                                                           |
| `src/components/ui/`                                                      | `button` (cva variants), `dialog` (Radix), `select-field`, `data-table` + `Pager`, `badge`, `alert`    |
| `src/lib/api-client.ts`                                                   | `rawBody` option (CSV upload)                                                                          |
| `src/lib/form-errors.ts`                                                  | `applyApiError`: problem+json field errors → form inputs                                               |
| `src/features/master-data/api.ts`                                         | Query keys, `useResourceList`, `useSaveResource`, `fetchList`, `runImport`                             |
| `src/features/master-data/use-list-state.ts`                              | Debounced search in URL, status filter, cursor stack                                                   |
| `src/features/master-data/resource-page.tsx`                              | Shared list frame: search, filters, table, pager, edit/new dialog, activate/deactivate confirm, import |
| `src/features/master-data/{warehouses,locations,items,partners}-page.tsx` | Columns + create/edit forms on the shared schemas                                                      |
| `src/features/master-data/import-dialog.tsx`                              | Choose file → preview → import; client-side template                                                   |
| `src/features/master-data/labels-page.tsx`                                | QR label sheet (locations or items), print styles                                                      |
| `src/features/master-data/master-data-layout.tsx`                         | Tabs                                                                                                   |
| `src/features/scan/{code-input,scan-page,lookup-api}`                     | "Scan or enter" combobox with suggestions; scan tester page                                            |
| `src/app/router.tsx`                                                      | Lazy-loaded routes `/master-data/*`, `/scan`, `/members`                                               |
| `src/app/root-layout.tsx`, `app.tsx`, `index.css`                         | Nav links, wider layout, `<Toaster>`, print CSS                                                        |

### Infra & docs

- `apps/api/package.json`: `csv-parse` 7.0.3, `files` + `seed-data`, `db:seed:prod`.
  `apps/api/Dockerfile` copies `seed-data/`.
- Web deps: `clsx`, `tailwind-merge`, `class-variance-authority`, `lucide-react`, `radix-ui`,
  `sonner`, `qrcode` (+ `@types/qrcode`). All passed the supply-chain policy with no exclusions.
- `docs/samples/*.csv` for trying imports.
- ADR [0013](../adr/0013-optimistic-concurrency-version-column.md),
  [0014](../adr/0014-keyset-pagination.md), [0015](../adr/0015-csv-import-transaction-savepoints.md);
  handbook [07 §1–2](../handbook/07-wms-domain.md), [03 §12](../handbook/03-database.md#12-phase-3-patterns-composite-keys-pattern-indexes-keyset-savepoints),
  [06 §8–10](../handbook/06-frontend.md#8-the-ui-kit-phase-3); architecture, glossary, demo script, READMEs, CHANGELOG.

---

## 3. Data flow walkthroughs

### Edit an item (optimistic concurrency + audit)

```mermaid
sequenceDiagram
  participant F as Item form (RHF + shared schema)
  participant Q as TanStack Query
  participant E as Express
  participant S as item.service
  participant D as PostgreSQL
  F->>F: validate (ItemFormSchema = CreateItemSchema + barcode text splitting)
  F->>Q: save {id, body:{version:3, name, barcodes,...}}
  Q->>E: PATCH /api/v1/items/:id  (Bearer JWT)
  E->>E: authenticate → requirePermission(master-data:manage) → validate(UpdateItemSchema)
  E->>S: update(ctx{orgId from token}, id, body)
  S->>D: BEGIN · SELECT item WHERE org_id AND id FOR UPDATE
  S->>S: version 3 == 3? else 409 STALE_VERSION
  S->>S: diff(current + barcodes, patch) → only real changes
  S->>D: barcodes owned by another item? → 409 DUPLICATE_CODE (names the SKU)
  S->>D: DELETE/INSERT item_barcodes · UPDATE items SET …, version = version + 1
  S->>D: INSERT audit_log {action:item.updated, changes:{…}} · COMMIT
  E-->>Q: 200 Item (version 4)
  Q->>Q: invalidate ['master-data'] → open lists refetch
```

### Import a locations CSV

```
Import dialog: choose file → text → POST /imports/locations?dryRun=true  (Content-Type: text/csv)
  → express.text (≤2 MB) → csv-parse (BOM, quotes) → header check (unknown/missing → 400)
  → BEGIN
      row 2: SAVEPOINT → find warehouse MAIN → parent? → CreateLocationSchema → upsert → RELEASE
      row 3: SAVEPOINT → parent "X" not found → ROLLBACK TO SAVEPOINT → error {line 3, parent}
      …
    dry run → ROLLBACK → 200 report {created, updated, unchanged, errors}
UI shows the preview; if clean → same request with dryRun=false → COMMIT (+ import.completed audit)
```

### Scan a label

```
CodeInput "loc:a-01-02" + Enter → GET /lookup?code=loc:a-01-02&mode=exact
  → parseScannedCode → {code: "A-01-02", forcedType: location}
  → SELECT locations ⋈ warehouses WHERE org_id AND code = 'A-01-02'   (all warehouses)
  → 200 {normalized, matches:[{type:location, label, detail:"MAIN · A/A-01/A-01-02"}]}
Typing "A-01" (no Enter) → mode=prefix, debounced 200 ms → LIKE 'A-01%' (escaped) → suggestions
```

---

## 4. Key concepts introduced

| Concept                                                         | Where to read                                                                                          |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Master data, location tree, kind vs type, deactivate-not-delete | [07 §1–2](../handbook/07-wms-domain.md)                                                                |
| Composite foreign keys for tenant safety                        | [03 §12.1](../handbook/03-database.md#121-composite-foreign-keys-for-tenant-safety)                    |
| Keyset pagination, opaque cursors                               | [ADR-0014](../adr/0014-keyset-pagination.md), 03 §12.3                                                 |
| Optimistic concurrency (lost updates), `FOR SHARE`              | [ADR-0013](../adr/0013-optimistic-concurrency-version-column.md), 03 §12.4                             |
| Savepoints; dry run by rollback                                 | [ADR-0015](../adr/0015-csv-import-transaction-savepoints.md), 03 §12.5                                 |
| N+1 queries and how to avoid them                               | 03 §12.6                                                                                               |
| shadcn-style UI kit, Radix accessibility                        | [06 §8](../handbook/06-frontend.md#8-the-ui-kit-phase-3)                                               |
| Server-paginated lists, cursor stack, server errors on forms    | [06 §9](../handbook/06-frontend.md#9-list-screens-server-state-cursor-paging-forms-with-server-errors) |
| Accessible combobox, scanner-friendly input, QR labels          | [06 §10](../handbook/06-frontend.md#10-the-scan-or-enter-input)                                        |

---

## 5. Why this design & how it scales

- **One generic resource layer** (routes factory, list frame in React) means the next
  entities (e.g. carriers, reason codes) cost a repository, a service and a page of columns.
  Phase 4–7 entities with real workflows get their own routes.
- **Service "ops" functions take a transaction**, so forms, CSV import and the seed share one
  implementation of every rule. They can't drift apart.
- **The database is the final guard**: UNIQUE for codes, composite FKs for tenancy, CHECKs for
  formats. The application checks first only to give **friendly** errors (which SKU owns that
  barcode).
- **Keyset pagination + `org_id`-first indexes**: list cost doesn't grow with table size or
  tenant count.
- **At 1,000 clients**: imports move to background jobs behind the same endpoint;
  `?q=` search moves to `pg_trgm` indexes; per-tenant custom fields as JSONB; UoM conversions;
  RLS as a third tenancy layer ([03 §11](../handbook/03-database.md#11-at-1000-clients),
  [07 §10](../handbook/07-wms-domain.md)).

---

## 6. How to run & verify

The 5435 PostgreSQL server must be running (it doesn't start by itself after a reboot):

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

Then open http://localhost:5173 and sign in with your `SEED_USER_PASSWORD`:

1. **Master data → Locations**: the demo layout. Try **Deactivate** on zone `A` → refused
   ("still has 1 active child"). Try **New location** with code `A-01-02` → error under Code.
   Create `A-01-05` under aisle A-01.
2. **Import CSV** → choose `docs/samples/locations-with-errors.csv` → error table, Import
   disabled. Choose `docs/samples/locations-zone-c.csv` → "5 to create" → Import.
3. **Items**: edit SKU-100 in two browser tabs, save both → the second gets "changed by someone
   else". Search `8901234567890` → the drill.
4. **Scan**: type `loc:c-01-02` + Enter; `8901234567890` + Enter; type `A-01` and watch
   suggestions.
5. **Labels**: QR sheet; Ctrl+P shows only the labels. Scan a label with a phone QR app: it
   reads `LOC:A-01-02`.
6. Sign in as `viewer@…`: everything readable, no New/Import/Edit buttons; the API would answer
   403 anyway.

```powershell
pnpm check
```

### Results on 2026-12-28

- `pnpm check`: exit 0 — shared 7, web 14, api **92** tests (32 new, all DB tests on `wms_test`).
  Lint clean after replacing `watch()` with `useWatch` (React Compiler warning).
- `pnpm build` ok; master-data pages, scan and labels are separate lazy chunks.
- `wms_dev`: migration 0002 present (3 migrations recorded); `db:seed` loaded 1 warehouse, 14
  locations, 3 items, 2 partners with 0 errors. Your 4 users were untouched.
- Browser (separate test stack on :3001/:5174 against `wms_test`, throwaway secrets, deleted
  afterwards): every step of the list above passed. Console showed only the intentional
  409/422 responses and the normal 401 from the pre-sign-in session check.

---

## 7. Common mistakes & debugging

| Symptom                                                     | Cause / fix                                                                                    |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Tests: `ECONNREFUSED 127.0.0.1:5435`                        | The hand-started 5435 server is down (e.g. its console was closed). Start it (§6)              |
| `pg_isready`: "rejecting connections" right after start     | Still recovering after an unclean stop; wait a few seconds                                     |
| Migration fails: "no unique constraint matching given keys" | FK created before its target. Use `unique()` constraints (03 §12.1) and read generated SQL     |
| 409 `STALE_VERSION` on save                                 | Someone saved first: reload and redo the change. API clients must send the `version` they read |
| Import: "Parent X not found … list parents before children" | Reorder the CSV top-down, or create the parent first                                           |
| Import: 415                                                 | Body sent as JSON/form; send the raw file with `Content-Type: text/csv`                        |
| Import: 400 "Unknown column"                                | Header typo; download the template for exact names (case doesn't matter)                       |
| Lookup finds two locations                                  | Same code in two warehouses; print labels with the prefix and pick from the list               |
| Lint: "Compilation Skipped: Use of incompatible library"    | RHF `watch()` in a component; use `useWatch({control, name})`                                  |

---

## 8. Self-check questions

1. Why does `locations` reference `warehouses(org_id, id)` instead of just `warehouses(id)`?
2. Page 1,000 of a list: why is keyset fast and OFFSET slow? What can keyset NOT do?
3. Alice and Bob edit the same item. Walk through what each request does and what Bob sees.
4. Why does saving an unchanged form not bump `version`?
5. In the CSV import, why does a failing row not abort the other rows, and why is nothing saved
   at the end if one row failed?
6. Why is the dry run implemented by really running and rolling back, instead of validating only?
7. Why do labels carry `LOC:` / `ITEM:` prefixes?
8. What does `FOR SHARE` on the parent protect against when adding a child location?
9. Why is a barcode the primary key of `item_barcodes` together with `org_id`?
10. Where do the import column names live, and which two programs read them?

---

## 9. What's next

**Phase 4 — Inventory core**: append-only `inventory_ledger` and derived balances per
bin × item, the single `inventory.post()` write path, on hand / allocated / available, stock
adjustments with reason codes (`inventory:adjust`), the stock-by-location and item-stock
screens, and "a bin with stock can't be deactivated" ([ADR-0005](../adr/0005-append-only-inventory-ledger.md)).
