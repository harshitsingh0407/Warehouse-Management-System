# 03 — Database: PostgreSQL, Drizzle, migrations, transactions

> ✅ **Written in Phase 2.** Sections 9 (inventory ledger) and parts of 10 are completed in
> Phase 4, when those tables exist.

**What you will understand after this chapter:** how data is stored and kept correct, how the
schema is defined in TypeScript and turned into SQL, how the same database is rebuilt on any
machine, and what "transaction", "lock" and "constraint" mean in practice.

---

## 1. Relational databases in one page

A **relational database** stores data in **tables**. A table has typed **columns** and holds
**rows**. Example (simplified `users` table):

| id (uuid) | email            | display_name  | is_active |
| --------- | ---------------- | ------------- | --------- |
| `0190…a1` | admin@acme.test  | Alex Admin    | true      |
| `0190…b2` | viewer@acme.test | Victor Viewer | true      |

- **Primary key (PK):** the column(s) that uniquely identify a row (`id`). Never reused.
- **Foreign key (FK):** a column that must match a PK in another table.
  `memberships.user_id → users.id` means "a membership can only point at a real user". The
  database refuses anything else.
- **Index:** a sorted lookup structure (a B-tree) on one or more columns, like a book's index.
  Without one, `WHERE email = …` reads every row ("sequential scan"); with one it jumps
  straight to the row. Indexes cost disk space and slow writes a little, so you add them for
  the queries you actually run.
- **Constraint:** a rule the database enforces on every write: `NOT NULL`, `UNIQUE`, `CHECK`,
  FK. Application code can have bugs; constraints cannot be bypassed.
- **SQL:** the language for all of it: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `CREATE TABLE`…

## 2. Why PostgreSQL ([ADR-0003](../adr/0003-postgres-and-drizzle.md))

| Need in a WMS                                      | PostgreSQL feature we use                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------- |
| Stock must never go negative / be double-booked    | Transactions, `SELECT … FOR UPDATE`, `CHECK (qty >= 0)`                   |
| Times across time zones (warehouse vs user vs UTC) | `timestamptz`                                                             |
| History that can't be rewritten (audit, ledger)    | Triggers that reject `UPDATE`/`DELETE`                                    |
| Flexible extra data (audit details)                | `jsonb`                                                                   |
| Many tenants in one DB, safely                     | Row-Level Security (Phase 10)                                             |
| Work queues (later: pick tasks)                    | `FOR UPDATE SKIP LOCKED`                                                  |
| Same behaviour on laptop, CI, cloud                | Version **16** everywhere: Windows service, `postgres:16` container, Neon |

MongoDB was rejected because inventory is relational (items, locations, balances, ledger all
reference each other) and needs multi-row transactions with strong integrity. MySQL would work,
but Postgres's constraints, `timestamptz`, partial indexes, RLS and Neon's free tier tipped it.

## 3. Our local setup

| Thing      | This laptop                                                        | Personal laptop / CI / cloud              |
| ---------- | ------------------------------------------------------------------ | ----------------------------------------- |
| Server     | PostgreSQL 16 Windows service (port in your `.env`, e.g. 5435)     | `postgres:16-alpine` container / Neon     |
| GUI        | pgAdmin 4 (for **looking**, never for changing schema)             | pgAdmin / Neon console                    |
| Login role | `wms_app` (LOGIN only, no superuser)                               | same name, different password per machine |
| Databases  | `wms_dev` (you click around), `wms_test` (wiped by every test run) | CI: `wms_test` in a service container     |
| Encoding   | **UTF8** (created from `template0`, see pitfall below)             | UTF8 (default on Linux)                   |
| Connection | `apps/api/.env` → `DATABASE_URL`, `DATABASE_URL_TEST`              | platform environment variables            |

A **connection string** packs everything into one URL:

```
postgres://wms_app:<password>@localhost:5435/wms_dev
           └─user─┘ └password┘ └──host──┘ └port┘ └db─┘
```

### Pitfall: "new encoding (UTF8) is incompatible with the encoding of the template database (WIN1252)"

The Windows installer creates the server with the Windows code page **WIN1252**, and the
default template `template1` inherits it. A database copied from `template1` must keep that
encoding. Fix: create the database from **`template0`**, the pristine template, which accepts
any encoding:

```sql
CREATE DATABASE wms_dev  OWNER wms_app ENCODING 'UTF8' TEMPLATE template0;
CREATE DATABASE wms_test OWNER wms_app ENCODING 'UTF8' TEMPLATE template0;
```

Why UTF8 matters: WIN1252 can't store `₹`, Hindi, Chinese or emoji. A supplier name with any of
those would fail or be corrupted, and behaviour would differ from Neon/CI (UTF8).
Verify: `SELECT datname, pg_encoding_to_char(encoding) FROM pg_database;`

## 4. Drizzle ORM: schema in TypeScript

An **ORM** (object-relational mapper) lets code work with tables through typed objects instead
of SQL strings. Drizzle is a thin one: queries look like SQL and compile to exactly one SQL
statement, so nothing is hidden.

**The schema is code** — [`apps/api/src/db/schema/`](../../apps/api/src/db/schema/):

| File          | Tables                                                           |
| ------------- | ---------------------------------------------------------------- |
| `columns.ts`  | Shared helpers: `id()` (UUIDv7 PK), `createdAt()`, `updatedAt()` |
| `identity.ts` | `organizations`, `users`, `memberships`, `refresh_tokens`        |
| `platform.ts` | `audit_log`, `idempotency_keys`                                  |
| `index.ts`    | Re-exports everything (drizzle-kit and the app read this)        |

```ts
// identity.ts (abridged)
export const users = pgTable(
  'users',
  {
    id: id(), // uuid PRIMARY KEY, UUIDv7 generated in the app
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(), // timestamptz NOT NULL DEFAULT now()
  },
  (t) => [
    uniqueIndex('users_email_lower_uq').on(sql`lower(${t.email})`), // case-insensitive unique
  ],
);
```

A typed query ([`auth.repository.ts`](../../apps/api/src/modules/auth/auth.repository.ts)):

```ts
const [row] = await exec
  .select()
  .from(users)
  .where(sql`lower(${users.email}) = lower(${email})`)
  .limit(1);
// SQL sent: select … from "users" where lower("users"."email") = lower($1) limit $2
```

`email` travels as a **parameter** (`$1`), never glued into the SQL string, so SQL injection is
impossible. If someone renames `users.email` in the schema, every query using it fails to
**compile**, not at 3 a.m. in production.

**Design choices visible in the schema**

- **UUIDv7 primary keys** — generated by the app (no DB round trip), unique across databases
  (safe to merge tenants or import data), and time-ordered, so inserts append to the end of the
  index instead of splitting random pages (UUIDv4's weakness at millions of rows).
- **`timestamptz` everywhere** — stores an absolute instant. `timestamp` (without tz) stores
  wall-clock text with no zone and silently shifts when servers/users are in other zones.
- **`text` + `CHECK` instead of Postgres `ENUM`** for roles/statuses — adding a value later is
  a one-line constraint change; altering an ENUM is awkward inside transactions.
- **Users are global, memberships are per tenant** — one person, one password, several
  organizations, a role in each ([chapter 05](05-auth-rbac.md)).

## 5. Migrations with drizzle-kit

A **migration** is a numbered SQL file that moves the schema one step forward. The list of
migrations in Git _is_ the history of the database. Any database, anywhere, is brought to the
current schema by applying the missing ones in order.

```
apps/api/drizzle/
├── 0000_init_identity_platform.sql   ← generated from the TS schema
├── 0001_audit_log_append_only.sql    ← hand-written (trigger), via --custom
└── meta/                             ← snapshots drizzle-kit diffs against (don't edit)
```

**Workflow when you change the schema**

```
1. edit src/db/schema/*.ts
2. pnpm db:generate            → drizzle-kit diffs schema vs last snapshot, writes 000N_*.sql
3. READ the SQL                → is it what you meant? (renames can look like drop + add!)
4. pnpm db:migrate             → apply to wms_dev; the test run applies it to wms_test
5. commit schema + SQL + meta together
```

For things the TypeScript DSL can't express (triggers, functions, RLS policies):
`pnpm --filter @wms/api db:generate:custom --name <what>` creates an empty numbered file to fill.

**How migrations are applied — our runner, not drizzle-kit.** drizzle-kit is a dev tool and
isn't installed in the production image. [`src/db/migrate.ts`](../../apps/api/src/db/migrate.ts)
uses Drizzle's runtime migrator, which records applied files in `drizzle.__drizzle_migrations`
(so re-running is a no-op), wrapped in a **PostgreSQL advisory lock**: if two API instances
deploy at once, the second waits for the first and then finds nothing to do.

| Script (from repo root)    | What it does                                                                                                         | Where it runs                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `pnpm db:generate`         | Write a new migration from schema changes                                                                            | dev only                                   |
| `pnpm db:migrate`          | Apply pending migrations to `DATABASE_URL`                                                                           | dev                                        |
| `pnpm db:seed`             | Add the demo org + 4 users if missing (idempotent)                                                                   | dev, hosted demo                           |
| `pnpm db:reset`            | **Drop everything**, migrate, seed. Refuses in production and on DBs not named `*_dev/_test/_local` unless `--force` | dev                                        |
| `node dist/cli/migrate.js` | Same as db:migrate, from the built image                                                                             | container `migrate` job, Render pre-deploy |
| (automatic)                | Test run: wipe + migrate `wms_test` once, `TRUNCATE` between tests                                                   | `pnpm test`, CI                            |

The CLI scripts need only `DATABASE_URL` (+ `SEED_USER_PASSWORD` for seeding), not the JWT
secret: a production migrate step shouldn't need application secrets.

## 6. Moving the database between machines

The database is never copied around as files. **The schema travels in Git; the data is
re-created by scripts.**

| What                                   | How it travels                                  | Command           |
| -------------------------------------- | ----------------------------------------------- | ----------------- |
| Schema (tables, constraints, triggers) | Versioned SQL migrations in `apps/api/drizzle/` | `pnpm db:migrate` |
| Reference / demo data                  | Seed scripts in Git (passwords from `.env`)     | `pnpm db:seed`    |
| Reset to a clean demo                  | Drop + migrate + seed                           | `pnpm db:reset`   |
| Connection details                     | Per machine, in git-ignored `apps/api/.env`     | —                 |
| A one-off real copy (rare)             | `pg_dump` / `pg_restore`, never committed       | —                 |

On a new machine: clone → `pnpm install` → create role/databases (UTF8!) → fill `.env` →
`pnpm db:reset`. Same result on this laptop, the personal laptop (container), CI and Neon.

**Rules**

1. Never change schema by hand in pgAdmin — it would exist on one machine only.
2. Never edit a migration that has been committed; add a new one. (Until the first commit we
   may still regenerate, as we did when renaming the `supervisor` role to `manager`.)
3. Prefer additive changes (add column → backfill → switch code → drop later) so old and new
   code can run side by side during a deploy.
4. PostgreSQL major version 16 everywhere.
5. Never commit `.env`, dumps or real client data.

## 7. Transactions & ACID

A **transaction** groups statements so they succeed or fail **together**:

```sql
BEGIN;
  INSERT INTO refresh_tokens (…) VALUES (…);      -- new token
  UPDATE refresh_tokens SET revoked_at = now() …; -- old token
COMMIT;   -- both saved. If anything failed: ROLLBACK, neither saved.
```

**ACID** = **A**tomic (all or nothing) · **C**onsistent (constraints hold after) · **I**solated
(concurrent transactions don't see each other's half-done work) · **D**urable (after COMMIT it
survives a crash).

In code: [`withTx(db, async (tx) => { … })`](../../apps/api/src/db/client.ts). Repositories take
a `DbExecutor` (either `db` or `tx`), so the **service** decides the transaction boundary and
the same repository function works inside or outside one.

**Isolation level.** Postgres default **READ COMMITTED**: each statement sees data committed
before it started. It doesn't prevent two transactions from reading the same row and both
deciding to change it ("lost update"). We prevent that with **row locks**:

```ts
// auth.repository.ts — findRefreshTokenForUpdate
select … from refresh_tokens where token_hash = $1 limit 1 FOR UPDATE
```

`FOR UPDATE` locks the row until COMMIT. A second request presenting the same refresh token
waits on that line, then sees it already rotated. In Phase 4 the same pattern protects stock
balances, always locking rows in a **fixed order** (e.g. by location id) so two transactions
never wait on each other in a circle (a **deadlock**; Postgres detects it and aborts one).

**The rollback trap (learned in this phase).** If a transaction throws, everything rolls back
— including writes you wanted to keep. Refresh-token reuse detection must _revoke_ the family
and _then_ answer 401. If we threw inside the transaction, the revocation would be undone.
So [`auth.service.ts`](../../apps/api/src/modules/auth/auth.service.ts) returns an outcome
from the transaction and throws **after** it commits. An integration test asserts the audit row
survives.

## 8. Constraints as the last line of defence

| Constraint (this phase)                            | Protects against                                       |
| -------------------------------------------------- | ------------------------------------------------------ |
| `users_email_lower_uq` (unique on `lower(email)`)  | Two accounts for Admin@x.com and admin@x.com           |
| `organizations_code_format_ck`                     | Codes like `acme corp!`                                |
| `memberships_role_ck`                              | A typo'd role that grants nothing (or too much)        |
| `refresh_tokens_revoked_ck`                        | "Revoked" without a reason, or a reason without a time |
| `memberships_pk (org_id, user_id)`                 | The same user added twice to one organization          |
| FKs with `ON DELETE CASCADE` (memberships, tokens) | Orphans when an org/user is deleted                    |
| FKs **without** cascade on `audit_log`             | Deleting a user erasing the record of what they did    |
| Trigger `audit_log_no_update_delete`               | Anyone rewriting history (raises `append-only`)        |

When the database rejects a write, [`translatePgError`](../../apps/api/src/lib/pg-errors.ts)
maps SQLSTATE `23505`/`23503`/`23514` to **409** problem+json. Drizzle wraps driver errors in
its own error type, so the translator walks the `cause` chain to find the Postgres error (a
bug found and fixed in this phase, with a test).

## 9. The inventory ledger tables

Built in Phase 4: append-only `inventory_transactions` (the ledger), maintained
`inventory_balances`, the single `inventory.post()` write path and the reconcile query
([ADR-0005](../adr/0005-append-only-inventory-ledger.md)). The database techniques are in
[§13](#13-phase-4-patterns-append-only-triggers-row-locks-deadlocks); the business meaning is in
[07 §3](07-wms-domain.md#3-inventory-core-ledger-balances-movements).

## 10. Indexes for multi-tenant queries

Rule: **tenant tables index `org_id` first**, because every query filters by it.
`audit_log_org_created_idx (org_id, created_at DESC)` serves "this org's recent activity" by
reading only that org's slice, newest first, with no sort step. `memberships` uses
`PRIMARY KEY (org_id, user_id)` for "members of this org" and a second index on `user_id` for
"which orgs is this user in" (login). From Phase 3 every master-data table follows the pattern
`UNIQUE (org_id, code)`.

## 11. At 1,000 clients

| Today (1–2 clients)                         | At 1,000 clients                                                                                               |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| One pool of 10 connections per API instance | Many instances × 10 would exceed Postgres's connection limit → **PgBouncer / Neon pooler** in transaction mode |
| One database                                | Primary for writes + **read replicas** for reports/dashboards                                                  |
| `audit_log`, later the ledger, grow forever | **Partition by month** (`PARTITION BY RANGE (created_at)`); detach/archive old months                          |
| Tenant isolation in code (`WHERE org_id`)   | Plus **Row-Level Security** policies so a missing filter returns nothing, not someone else's data              |
| `wms_app` owns the tables                   | Separate roles: `migrator` (DDL, runs migrations) vs `app_runtime` (DML only, can't `TRUNCATE`/`DROP`)         |
| `db:reset` for demos                        | Never in production; restore drills from point-in-time backups instead                                         |
| Migrations run on deploy                    | Expand/contract migrations, `CREATE INDEX CONCURRENTLY`, lock timeouts so a migration never blocks traffic     |
| Refresh tokens kept forever                 | Nightly job deletes expired/revoked tokens and expired idempotency keys                                        |

See [chapter 11](11-scaling.md) for the full scaling path.

## 12. Phase 3 patterns: composite keys, pattern indexes, keyset, savepoints

Migration `0002_master_data.sql` adds warehouses, locations, items, item_barcodes and partners.
It introduces five techniques that later phases reuse.

### 12.1 Composite foreign keys for tenant safety

A normal FK `locations.warehouse_id → warehouses.id` only checks that the warehouse **exists**,
in any tenant. We reference `(org_id, id)` instead:

```ts
// apps/api/src/db/schema/master-data.ts
unique('warehouses_org_id_uq').on(t.orgId, t.id),            // on the parent: a target for FKs
foreignKey({ name: 'locations_warehouse_fk',
             columns: [t.orgId, t.warehouseId],
             foreignColumns: [warehouses.orgId, warehouses.id] }),
```

Now a location row with ACME's `org_id` and GLOBEX's warehouse id is rejected by PostgreSQL
(error 23503). The `(org_id, id)` pair is already unique because `id` is; the extra UNIQUE
constraint exists only so an FK may point at it.

**A bug we hit:** the first generated migration created these as UNIQUE **indexes** after the
tables, but added the FKs earlier in the same file, and PostgreSQL refused. Declaring them with
`unique()` (a table **constraint**) puts them inside `CREATE TABLE`, before any FK. Lesson: read
generated SQL before applying it.

The parent FK uses three columns, `(org_id, warehouse_id, parent_id) → (org_id, warehouse_id, id)`,
so a parent must also be in the same **warehouse**. When `parent_id` is NULL (a root location),
the default `MATCH SIMPLE` skips the check.

### 12.2 `text_pattern_ops` for prefix searches on paths

`locations.path` (`A/A-01/A-01-02`) answers "everything under aisle A-01" with
`WHERE path LIKE 'A/A-01/%'`. A normal B-tree index helps `LIKE 'prefix%'` only under the "C"
collation. Our databases use a locale collation, so the index is declared with the
`text_pattern_ops` operator class, which compares raw characters and makes prefix LIKE usable:

```ts
index('locations_org_wh_path_idx').on(t.orgId, t.warehouseId, t.path.op('text_pattern_ops'));
```

### 12.3 Keyset pagination

```sql
SELECT … FROM items WHERE org_id = $1 AND (sku, id) > ($cursorSku, $cursorId)
ORDER BY sku, id LIMIT 26;
```

The row-value comparison `(a, b) > (x, y)` means "after this row in (a, b) order". With the
`(org_id, sku)` index it is a direct seek, so page 1,000 is as fast as page 1. Why not OFFSET:
[ADR-0014](../adr/0014-keyset-pagination.md). Code: `modules/masterdata/common/keyset.ts`.

### 12.4 Optimistic concurrency

`version int` + `UPDATE … SET version = version + 1` after comparing versions on a row read
`FOR UPDATE`: [ADR-0013](../adr/0013-optimistic-concurrency-version-column.md). Note the two
kinds of locking working together: `FOR UPDATE` serialises two saves that arrive at the same
instant, and `version` catches the far more common case of saves seconds apart, each based on
an old read.

`FOR SHARE` also appears: when adding a child, we lock the **parent** in share mode. Other
children can still be added concurrently, but nobody can deactivate the parent (which needs
`FOR UPDATE`) until we commit. That closes the race "deactivate zone A while someone adds an
aisle to it".

### 12.5 Savepoints

In PostgreSQL, one failed statement poisons the whole transaction: every later statement gets
"current transaction is aborted". A **savepoint** is a bookmark inside the transaction that
you can roll back to:

```sql
BEGIN;
  SAVEPOINT row_2;  INSERT …;  RELEASE SAVEPOINT row_2;          -- ok
  SAVEPOINT row_3;  INSERT … -- duplicate code → error
                    ROLLBACK TO SAVEPOINT row_3;                  -- only row 3 undone
  SAVEPOINT row_4;  …
ROLLBACK;  -- dry run, or errors were found   |   COMMIT; -- clean real run
```

In Drizzle, calling `tx.transaction(...)` inside a transaction issues exactly these statements.
The CSV import ([ADR-0015](../adr/0015-csv-import-transaction-savepoints.md)) uses them to
collect every row error in one pass.

### 12.6 Correlated sub-select instead of N+1

Each item row returns its barcodes as an array in the **same** query:

```sql
SELECT items.*, coalesce((SELECT array_agg(barcode ORDER BY barcode)
                          FROM item_barcodes b
                          WHERE b.org_id = items.org_id AND b.item_id = items.id), '{}')
FROM items …
```

The alternative, one query per item for its barcodes, is the classic **N+1 problem**: 25 rows
→ 26 queries. A plain JOIN would repeat each item once per barcode.

## 13. Phase 4 patterns: append-only triggers, row locks, deadlocks

Migrations `0003_inventory_ledger_balances.sql` (generated) and
`0004_inventory_ledger_append_only.sql` (hand-written) add the inventory tables. The code is in
[`inventory.posting.ts`](../../apps/api/src/modules/inventory/inventory.posting.ts) and
[`inventory.repository.ts`](../../apps/api/src/modules/inventory/inventory.repository.ts).

### 13.1 Two tables, one truth

```
inventory_transactions (ledger, append-only)          inventory_balances (running totals)
id  movement  type        bin      item     Δ   after   bin      item     on_hand allocated
t1  m1        ADJUSTMENT  A-01-03  SKU-200 +40   40     A-01-03  SKU-200   35      0
t2  m2        MOVE        A-01-03  SKU-200  −5   35     A-01-02  SKU-200    3      0
t3  m2        MOVE        A-01-02  SKU-200  +5    5
t4  m3        ADJUSTMENT  A-01-02  SKU-200  −2    3
```

**Invariant:** for every (bin, item), `SUM(Δ) = on_hand`. A balance is a cache of the ledger:
screens read it in O(1) instead of summing millions of rows. Writing both in **one transaction**
keeps them equal. `GET /inventory/reconcile` re-checks the invariant with a `FULL JOIN` of
`SUM … GROUP BY` against the balances.

### 13.2 Append-only with a trigger

```sql
CREATE TRIGGER inventory_transactions_no_update_delete
  BEFORE UPDATE OR DELETE ON inventory_transactions
  FOR EACH ROW EXECUTE FUNCTION inventory_transactions_reject_change();  -- RAISE EXCEPTION
```

The database itself refuses to edit history: a bug, a careless SQL console session or a
compromised API process can't rewrite it. A mistake is corrected the accountant's way, with a
compensating `ADJUSTMENT` row. (A test runs `UPDATE` and `DELETE` and expects both to fail.)

### 13.3 Row locks: `FOR UPDATE` and `FOR SHARE`

`SELECT … FOR UPDATE` locks the rows it returns until the transaction ends. A second
transaction asking for the same rows **waits**, then reads the committed new value. Two
operators taking 6 from a bin that has 10:

```
T1: lock A-01 (10) → 10−6=4 ✔ → write 4 → COMMIT
T2:        lock A-01 … waits … gets 4 → 4−6 < 0 → 422 INSUFFICIENT_STOCK → ROLLBACK
```

Without the lock both would read 10, both write 4, and 6 units would vanish ("lost update").

`FOR SHARE` is weaker: many transactions may hold it at once, but it blocks `FOR UPDATE`.
Posting takes `FOR SHARE` on the bins and items, and deactivation takes `FOR UPDATE` on the bin
and then checks for stock. So "deactivate A-01" and "put stock into A-01" can never interleave.

### 13.4 Deadlocks and the fixed lock order

A **deadlock**: T1 holds bin A and waits for B; T2 holds B and waits for A. Neither can move.
PostgreSQL detects this after `deadlock_timeout` (1 s) and kills one transaction with error
`40P01`. The fix is a rule, not a retry: **every transaction locks rows in the same global
order**. Posting sorts its lines by `(location_id, item_id)` and locks with
`ORDER BY location_id, item_id FOR UPDATE`. Now A→B and B→A both lock A first: the second waits
instead of deadlocking. A test fires 10 opposite moves at once and expects 10 × 201.

(The JS sort uses plain code-unit comparison, not `localeCompare`, so it matches PostgreSQL's
`uuid` ordering exactly.)

### 13.5 Create-if-missing under concurrency

The first time an item enters a bin there is no balance row to lock. Posting runs
`INSERT … ON CONFLICT (org_id, location_id, item_id) DO NOTHING` before the `SELECT … FOR UPDATE`.
If two transactions insert the same key at once, the unique index makes the second wait for the
first and then "do nothing". Both then lock the single row. No duplicates and no
"SELECT, then INSERT" race.

### 13.6 Keyset on time, at microsecond precision

The ledger is listed newest first: `ORDER BY created_at DESC, id DESC` with the cursor
`(created_at, id) < ($1, $2)`, served by `(org_id, created_at DESC, id DESC)` indexes (one each
for "by bin" and "by item"). PostgreSQL stores microseconds; a JS `Date` keeps only
milliseconds. A cursor built from a `Date` would skip or repeat rows. So the query also selects
`created_at::text`, and the cursor carries that exact text.

## 14. Phase 5 patterns: header locks, cross-module lock order, workflow CHECKs

### 14.1 Lock the header row first

Receiving, voiding, completing and putaway all start with
`SELECT … FROM asns WHERE org_id = $1 AND id = $2 FOR UPDATE`. The ASN row acts as a **mutex
for its own workflow**: two commands on the same ASN run one after the other, each seeing the
other's result. Commands on different ASNs never wait for each other. Ten parallel receipts on
one ASN (a test) all succeed, one at a time, and the totals add up.

### 14.2 One lock order across modules

Phase 4 fixed the order inside `postMovement()` (bins/items `FOR SHARE`, then balances
`FOR UPDATE` sorted). Phase 5 adds rows on top, always in the same order:

```
asns (FOR UPDATE) → tasks (FOR UPDATE) → postMovement(): locations/items → balances
```

Every inbound command and task completion follows this order, so they can wait for each other
but never deadlock. The hardest case is tested: two operators finish the **last two** putaway
tasks of an ASN at the same instant. Both lock the ASN first; the second waits, then counts zero
unfinished tasks only after the first committed, so the ASN is closed exactly once.

### 14.3 CHECKs that describe the workflow

- `asns_checked_in_ck`: status not in (OPEN, CANCELLED) ⇒ dock, arrived_at and carrier are set.
- `receipt_lines`: `(voided_at IS NULL) = (void_movement_id IS NULL)`: a void is all or nothing.
- `tasks_done_ck`: a DONE task has a target bin and a completion time.
- `asn_lines`: unique `(asn_id, item_id)` (one line per item) and `expected_qty > 0`.

The code checks all of these first and returns friendly errors; the constraints make sure a
future bug produces an error instead of a half-true record.

### 14.4 Composite foreign keys that include the warehouse

The dock on an ASN and the bins on a task reference `locations (org_id, warehouse_id, id)`, not
just `id`. So the database itself refuses "ASN for warehouse MAIN, dock in warehouse EAST",
on top of the tenant safety from §12.1.

### 14.5 Correlated sub-selects for list totals

The ASN list shows "received / expected" per row. Rather than loading every line, the list
query computes `lineCount`, `expectedTotal` and `receivedTotal` with correlated sub-selects
(§12.6), so one query returns the whole page.

## 15. Phase 6 patterns: reservations, read-then-lock, `SKIP LOCKED`

### 15.1 A reservation is a column, not a movement

`inventory_balances` already had `allocated` (Phase 4). Phase 6 starts using it:
`available = on_hand − allocated`, and the CHECK `0 ≤ allocated ≤ on_hand` holds in the
database. The `allocations` table says _which order_ holds _which part_. No ledger rows are
written for a reservation: the ledger is for goods that moved (ADR-0020).

### 15.2 Read without locks, then lock and re-check

Allocation first reads candidate bins **without locks** (a normal SELECT ordered home bin
first, then path). Then it locks just the chosen balance rows (`FOR UPDATE`, sorted like every
other stock write) and re-reads `available`. Between the two steps another order may have
reserved some units; the re-read sees that, and `reserveStock()` refuses to go below zero.
Why not lock everything up front? Locking all candidate rows of a popular item would make every
order for that item wait in line. Reading first and locking only what we will touch keeps
waiting short. A test races three orders for 5 units: exactly 5 are reserved in total.

### 15.3 Lock order, extended

```
orders (FOR UPDATE) → tasks (FOR UPDATE) → locations/items (FOR SHARE) → balances (FOR UPDATE, sorted)
```

Same shape as inbound (§14.2), with the order as the header row. Allocate, release, cancel, pick
and ship all follow it, so outbound, inbound and stock moves can wait for each other but not
deadlock.

### 15.4 `FOR UPDATE SKIP LOCKED`: a queue without a queue server

`SKIP LOCKED` tells Postgres: "if another transaction holds this row, pretend it isn't there".
That turns an ordinary table into a safe work queue: four pickers asking for work at the same
moment each lock a different OPEN task (tested). It's the standard Postgres pattern for job
queues, and it is why we don't need Redis or a message broker for task distribution. Use it only
for "give me any one": for "this specific row", skipping would silently hide it.

### 15.5 One CHECK for a polymorphic table

`tasks` holds two kinds of work. `tasks_source_ck` says what each needs:
PUTAWAY ⇒ `asn_id` set; PICK ⇒ `order_id` and `allocation_id` set. A new task type adds a
branch to this CHECK, so a half-filled task can't be stored even by a buggy caller.

## 16. Phase 7 patterns: snapshot under lock, counter table, advisory lock

### 16.1 A snapshot taken under a row lock

A count line stores `expected_qty`, the system's on-hand **at the moment the bin was counted**.
Reading it without a lock would leave a gap: a pick could commit between "read 40" and "save
counted 39", and the line would compare against a number that was already wrong. So the submit
transaction locks first, in the usual order:

```
counts (FOR UPDATE) → tasks (FOR UPDATE) → balances of that bin + scanned items (FOR UPDATE, sorted)
```

and only then reads on-hand and inserts the lines. Any pick or put-away into that bin waits a few
milliseconds and runs after. Approval later re-locks the same balances and compares: equal ⇒
nothing moved since the snapshot; different ⇒ `COUNT_STALE`. This "snapshot + compare later" is
**optimistic concurrency on data you don't own**: we can't put a `version` on balances for every
reader, so we remember the value we saw and check it is still true (ADR-0022).

### 16.2 A counter table for human numbers

Document numbers (CC-0001) must be per organization, start at 1 and have no gaps. A Postgres
`SEQUENCE` is global and skips numbers on rollback, so we use a small table:

```sql
INSERT INTO org_sequences (org_id, name, value) VALUES ($1, 'count', 1)
ON CONFLICT (org_id, name) DO UPDATE SET value = org_sequences.value + 1
RETURNING value;
```

One statement creates the row the first time and increments it afterwards. Because it runs
**inside the caller's transaction**, the row stays locked until commit: a second creator waits,
and a rollback gives the number back, so there are no gaps. The cost: creators of _the same
organization_ queue for a moment. That is fine for documents a person creates; a table written
thousands of times per second would use a sequence and accept gaps (ADR-0023).

### 16.3 A transaction-scoped advisory lock

"One open count per bin" spans rows that don't exist yet: two managers could each check "A-01-03
is free" and both insert. There is no row to lock, and a unique index can't express "unique
among open counts". An **advisory lock** is a lock on a number that means whatever we decide:

```sql
SELECT pg_advisory_xact_lock(hashtext('counts:create:' || $orgId));
```

Every count creation in an organization takes it first, so creations run one after another; the
second sees the first one's bins and gets `BIN_ALREADY_IN_COUNT`. `_xact_` means Postgres
releases it at commit or rollback, so it can't leak. It is per organization, so tenants never
wait for each other. A test fires three creates at once and gets CC-0001, CC-0002, CC-0003.

### 16.4 Nullable columns guarded by a per-type CHECK

A COUNT task has no item and no quantity (it is blind: the operator finds out what is there).
`tasks.item_id` and `tasks.qty` became nullable, and `tasks_item_ck` says exactly when:

```sql
CHECK ((type = 'COUNT' AND item_id IS NULL AND qty IS NULL)
    OR (type <> 'COUNT' AND item_id IS NOT NULL AND qty > 0))
```

So put-aways and picks still _must_ have an item and a positive quantity, and counts must have neither. Making a column
nullable is cheap; making it nullable **without** such a CHECK quietly weakens every other row
type. On the code side, `movingWork()` in the task service narrows the TypeScript type for
put-away and pick, and the task list switched to a `LEFT JOIN items`.

## 17. Phase 9 patterns: aggregates, one snapshot, time zones, `EXPLAIN`

The dashboard ([ADR-0026](../adr/0026-dashboard-live-aggregates-one-snapshot.md)) is the first
place where we _read a lot and write nothing_. The SQL is in
`apps/api/src/modules/dashboard/dashboard.repository.ts`.

### 17.1 Many counters, one pass: `FILTER`

```sql
SELECT count(*) FILTER (WHERE status = 'OPEN')::int        AS "open",
       count(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS "inProgress",
       count(*) FILTER (WHERE status = 'OPEN' AND created_at < $staleBefore)::int AS "staleOpen",
       min(created_at) FILTER (WHERE status = 'OPEN')      AS "oldestOpenAt"
  FROM tasks WHERE org_id = $org AND warehouse_id = $wh AND type = ANY($types)
 GROUP BY type
```

`FILTER (WHERE …)` makes an aggregate count only the rows that match, so four numbers come from
one scan instead of four queries. `::int` matters: Postgres returns `count(*)` as `bigint`, which
the driver hands to JavaScript as a _string_ (a bigint may not fit a JS number).

### 17.2 All tiles from the same moment: `REPEATABLE READ, READ ONLY`

The default isolation (`READ COMMITTED`) takes a fresh snapshot **per statement**. Six queries,
six moments: a receive committing between the stock query and the movements query would make the
tiles disagree. In `REPEATABLE READ` the snapshot is taken at the first query and **kept** for the
whole transaction:

```ts
db.transaction(fn, { isolationLevel: 'repeatable read', accessMode: 'read only' });
```

`READ ONLY` refuses any write (a bug can't modify data through this path) and lets Postgres skip
some bookkeeping. Readers never block writers in Postgres (MVCC, §7), so a long dashboard query
doesn't slow down receiving.

### 17.3 "Today" depends on where the warehouse is

Timestamps are stored as `timestamptz` (an absolute instant). "Today" is a calendar idea that only
exists in a place. The window starts are computed in one query:

```sql
SELECT d AS today,
       (d::timestamp AT TIME ZONE $tz)          AS "todayStart",     -- local midnight → instant
       ((d - 13)::timestamp AT TIME ZONE $tz)   AS "movementStart"
  FROM (SELECT ($now::timestamptz AT TIME ZONE $tz)::date AS d) AS local
```

- `instant AT TIME ZONE 'Asia/Kolkata'` → the wall-clock time there (no zone) → `::date` = the
  local day.
- `local_timestamp AT TIME ZONE 'Asia/Kolkata'` → back to an absolute instant.

At 20:00 UTC on 10 March it is already 01:30 on 11 March in India; the integration test pins the
clock there and checks that a movement at 18:00 UTC counts on the 10th and one at 19:00 UTC on
the 11th. `$now` comes from the injected clock (`AppDeps.now`), never `now()` inside SQL, so
tests are deterministic. Daylight saving is handled by Postgres's time-zone database.

### 17.4 Reading a plan: `EXPLAIN (ANALYZE, BUFFERS)`

`pnpm db:seed:volume` creates a disposable tenant (5,000 bins, 500 items, 200,000 ledger rows over
90 days) and prints plans. Two of them taught us something:

**Movements per day (~50 ms).**

```text
Bitmap Heap Scan on inventory_transactions t  (rows=30588)
  -> Bitmap Index Scan on inventory_tx_org_created_idx
       Index Cond: (org_id = … AND created_at >= …)
Hash Join … locations   ->   HashAggregate (day, type)
```

The `(org_id, created_at)` index (created in Phase 4 for the ledger page) finds only the last 14
days (30,588 of 200,000 rows). Without it the plan would read all 200,000.

**Stock tiles (~230 ms, the slowest part).** The plan reads all ~192,000 balance rows of the
warehouse (an index scan with ~216,000 buffer hits), because "units on hand" is by definition a sum
over every bin and item. No index makes a full sum cheap; only _not summing at read time_ does. The
options are listed in [handbook 11 §6](11-scaling.md#6-measured-the-dashboard-at-200000-movements):
a running-totals table maintained by the posting code, or a cache.

How to read a plan: start at the **innermost** line (it runs first); compare `rows=` estimated vs
actual (a big difference means stale statistics: run `ANALYZE`); look for `Seq Scan` on big
tables and for high `Buffers: shared read` (disk) vs `hit` (memory).
