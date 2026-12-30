# ADR-0014: Keyset (cursor) pagination for every list endpoint

- **Status:** Accepted
- **Date:** 2026-12-28

## Context

Every list screen (warehouses, locations, items, partners, and later stock, orders, the audit
log) shows data a page at a time. A demo tenant has a few dozen rows; a real 3PL client can have
100,000 SKUs and millions of ledger rows. The paging method we choose now becomes part of the
public API contract, so it is expensive to change later.

## Options considered

1. **OFFSET/LIMIT** (`?page=40&size=25` → `OFFSET 975 LIMIT 25`): easy, and it can show "page
   40 of 412". But the database must read and discard all 975 earlier rows, so deep pages get
   slower and slower. Rows inserted or deleted meanwhile shift the pages, so users see
   duplicates or miss rows. It also needs a `COUNT(*)`, which is slow on big tables.
2. **Keyset / cursor**: remember the sort key of the last row sent and ask for rows after it:
   `WHERE (code, id) > ($lastCode, $lastId) ORDER BY code, id LIMIT 26`. Each page is an index
   seek, so it costs the same at any depth, and pages stay stable while data changes. It
   can't jump to an arbitrary page number.

## Decision

Option 2, with these rules:

- Sort key `(code, id)` (`(sku, id)` for items). `id` (UUIDv7) breaks ties where codes repeat,
  e.g. the same location code in two warehouses.
- Contract: `GET /x?limit=25&cursor=…` → `{ data: [...], page: { limit, nextCursor } }`;
  `nextCursor` is `null` on the last page.
- The cursor is **opaque**: base64url JSON. Clients must not build or parse it, so we can change
  the sort key later. A malformed cursor is a 400, never a 500.
- The server fetches `limit + 1` rows to know whether there is a next page, with no `COUNT`.
- The UI keeps a stack of cursors: Next pushes one, Previous pops one. Changing a search or
  filter goes back to page 1.

## Consequences

- Good: constant-time pages, stable under concurrent writes, one query per page, and one shape
  for every list endpoint (shared `listResponseSchema`).
- Trade-off: no "page N of M" and no jumping to the last page. Warehouse users search and
  filter far more than they browse, so this fits how the screens are used.
- Trade-off: sorting by another column needs that column in the cursor and in an index. We add
  it per screen when a real need appears.
- At 1,000 clients: this is the method that keeps working. Indexes start with `org_id`, so each
  tenant's pages are an index range of their own.
