# ADR-0015: CSV import as one transaction with a savepoint per row and a real dry run

- **Status:** Accepted
- **Date:** 2026-12-28

## Context

Onboarding a client means loading their layout (hundreds of bins), item catalogue (thousands of
SKUs) and partners from spreadsheets. Typing that into forms isn't realistic. The import must:

- apply exactly the same rules as the forms (codes, hierarchy, home bin, unique barcodes…);
- report **every** problem in one go, with the line number, not one error per attempt;
- never leave a half-imported file behind;
- let the user preview the result before saving.

## Options considered

1. **Row by row, each committed separately**: errors don't block the good rows, but a failed
   import leaves a partial state that is hard to fix or retry.
2. **Validate everything in application code first, then insert**: catches format errors, but
   not what only the database knows: an existing code, a parent created by an earlier row,
   a barcode owned by another item, a concurrent change.
3. **Background job with a staging table**: right for files of 100,000+ rows; overkill now.
4. **One transaction, one SAVEPOINT per row, real dry run**: every row runs through the normal
   service operations inside a savepoint. A failing row is rolled back to its savepoint and its
   error recorded, and the loop continues. At the end, if this is a dry run **or** any row
   failed, everything is rolled back. Otherwise it commits.

## Decision

Option 4.

- `POST /api/v1/imports/{warehouses|locations|items|partners}?dryRun=true|false`, body
  `text/csv` (≤ 2 MB, ≤ 5,000 rows), parsed with `csv-parse` (quotes, embedded commas, BOM).
- Structural problems (unknown or missing columns, broken CSV, too many rows) → **400** before
  any database work.
- Rows are **upserted by code**. A column missing from the file leaves that field untouched,
  and an empty cell clears an optional field. Structural fields (location kind/parent,
  partner type) can't change.
- Dry run → **200** report `{ created, updated, unchanged, errors[] }`, nothing saved.
- Real run, no errors → **200** report, `committed: true`, plus one `import.completed` audit row
  (each record also gets its normal `*.created` / `*.updated` audit row, `source: "import"`).
- Real run with errors → **422 `IMPORT_REJECTED`**, problem+json `errors` like
  `line.7.parent`, nothing saved.
- The demo seed loads `apps/api/seed-data/*.csv` through this same service.

## Consequences

- Good: one code path for forms, imports and the seed, so the rules can't drift apart. The
  preview is exact, because it really runs, including database-only checks. Imports are
  all-or-nothing and idempotent (re-importing a file reports "unchanged").
- Trade-off: one transaction holds row locks while it runs (about 1–3 s for 5,000 rows here),
  and savepoints add a little overhead per row.
- Trade-off: a row that depends on a failed earlier row also fails ("parent not found"). The
  report makes this visible, and fixing the first error fixes both.
- At 1,000 clients: large files move to option 3 (upload to object storage, background worker,
  progress polling, chunked transactions) behind the **same** endpoint contract and the same
  per-row importer functions.
