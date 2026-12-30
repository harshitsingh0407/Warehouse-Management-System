# ADR-0006: Multi-tenancy with a shared schema and `org_id`

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

The product will serve many client companies (tenants). One tenant must never see another's data.

## Options considered

1. **Database per tenant** — strongest isolation, but N databases to migrate, back up and pay for.
2. **Schema per tenant** — good isolation, but migrations run N times and connection pooling
   gets harder; breaks down around a few hundred tenants.
3. **Shared schema, `org_id` on every row** — one database, one migration; isolation enforced in
   code, and later also by Postgres **Row-Level Security** (RLS).

## Decision

Option 3. `org_id` comes from the authenticated token (never from the request body) and every
repository query filters by it. Tests assert that tenant A cannot read tenant B's rows.

## Consequences

- Good: cheapest to operate; scales to thousands of small/medium tenants; cross-tenant reporting
  for us as operators is possible.
- Risk: one missing `WHERE org_id = …` leaks data → mitigated by a repository base that always
  applies it, tests, and (at scale) RLS as a database-level safety net.
- At 1,000 clients: enable RLS; move a very large or regulated tenant to its own database
  (hybrid model) without changing the code shape.
