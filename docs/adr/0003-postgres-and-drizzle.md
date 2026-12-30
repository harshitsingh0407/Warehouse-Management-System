# ADR-0003: PostgreSQL 16 + Drizzle ORM + versioned SQL migrations

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

Inventory data must never be wrong: no negative stock, no double allocation, no lost updates when
two operators act on the same bin. We need transactions, row locking, constraints, and a way to
move the schema identically between this laptop, the personal laptop, CI and production.

## Options considered

1. **MongoDB / document DB** — flexible schema, but multi-document transactions and relational
   integrity (FKs, CHECKs) are weaker; inventory is inherently relational.
2. **MySQL** — solid, but Postgres has richer features we use: `CHECK` constraints, partial
   indexes, `SKIP LOCKED`, Row-Level Security, `timestamptz`, JSONB, excellent free hosting (Neon).
3. **PostgreSQL** with:
   - **Prisma** — great DX, but its own schema language, a query engine layer, and less control
     over locking SQL.
   - **Raw SQL (pg)** — full control, no type safety.
   - **Drizzle ORM** — TypeScript schema, SQL-like typed query builder, `FOR UPDATE` support,
     generates plain `.sql` migration files with drizzle-kit.

## Decision

PostgreSQL **16** everywhere (local service 16.4, `postgres:16` container, Neon 16) and
**Drizzle ORM + drizzle-kit** with migrations committed to Git.

## Consequences

- Good: types flow from the DB schema to the API to the frontend; migrations are readable SQL
  reviewed in PRs; `pnpm db:migrate` rebuilds any database from zero.
- Rules: never change schema by hand in pgAdmin; never edit a committed migration; prefer
  additive changes (add column → backfill → switch → drop later) for zero-downtime deploys.
- At 1,000 clients: Postgres scales vertically a long way, then via connection pooling
  (PgBouncer / Neon pooler), read replicas for reports, and partitioning the ledger by month.
