# ADR-0023: Generated document numbers from a per-organization counter table (`org_sequences`)

- **Status:** Accepted
- **Date:** 2026-12-28
- **Builds on:** [ADR-0006](0006-multi-tenancy-shared-schema.md)

## Context

ASNs and sales orders carry numbers the user types (ASN-1001, SO-5001: they come from the
supplier's or customer's paperwork). A cycle count has no outside paperwork, so the system must
number it: CC-0001, CC-0002… The numbers must be **per organization** (Acme's first count is
CC-0001, and so is Globex's), **unique**, and ideally **without gaps**, because auditors ask
"where is CC-0007?".

## Options considered

1. **`MAX(count_number) + 1`** at insert time: two parallel inserts read the same max; one of
   them fails on the unique index.
2. **One PostgreSQL `SEQUENCE`**: fast and safe, but global (Acme would get CC-0001, Globex
   CC-0002). One sequence per organization means DDL for every new tenant. A sequence also
   never rolls back, so a failed request leaves a gap.
3. **A counter table** `org_sequences (org_id, name, value)` incremented with one atomic
   statement inside the caller's transaction.

## Decision

Option 3. `nextSequenceValue(tx, orgId, 'count')` runs

```sql
INSERT INTO org_sequences (org_id, name, value) VALUES ($org, 'count', 1)
ON CONFLICT (org_id, name) DO UPDATE SET value = org_sequences.value + 1
RETURNING value
```

in the same transaction as the insert that uses the number. `formatDocumentNumber('CC', 7)`
gives `CC-0007`. The unique index `(org_id, count_number)` stays as the final guard.

## Consequences

- Good: per tenant, gap-free (a rolled-back request rolls the increment back), no DDL per tenant,
  and one helper for every future generated number (shipments, invoices, labels).
- Good: tested: three parallel creates get CC-0001, CC-0002 and CC-0003.
- Trade-off: the counter row stays locked until the caller commits, so creates of the SAME
  counter in the SAME organization run one after another. For documents created a few times a
  minute that is invisible. A counter needed thousands of times a second would switch to a
  `SEQUENCE` and accept gaps.
