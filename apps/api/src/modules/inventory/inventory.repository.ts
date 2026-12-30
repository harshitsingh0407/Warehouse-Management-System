import { and, asc, desc, eq, gt, inArray, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../../db/client.js';
import {
  inventoryBalances,
  inventoryTransactions,
  items,
  locations,
  tasks,
  users,
  warehouses,
} from '../../db/schema/index.js';
import { afterCursor, type Cursor } from '../../lib/keyset.js';
import { containsAny, escapeLike } from '../../lib/search.js';

/**
 * SQL for the inventory module. Every query filters by org_id (ADR-0006). The two tables are
 * WRITTEN only from inventory.posting.ts; everything here except the writes used by posting
 * is read-only.
 */

export type BalanceRow = typeof inventoryBalances.$inferSelect;
export type LedgerRow = typeof inventoryTransactions.$inferSelect;
export type LedgerInsert = typeof inventoryTransactions.$inferInsert;

// ------------------------------------------------------------------ posting support

export interface StockLocationRow {
  id: string;
  code: string;
  kind: string;
  isActive: boolean;
  warehouseId: string;
}

/**
 * Bins taking part in a movement, locked FOR SHARE in id order. The share lock means nobody can
 * deactivate them (deactivation takes FOR UPDATE) until our movement commits, so "a bin with
 * stock is never inactive" holds without races.
 */
export function lockLocationsForPosting(
  exec: DbExecutor,
  orgId: string,
  ids: string[],
): Promise<StockLocationRow[]> {
  return exec
    .select({
      id: locations.id,
      code: locations.code,
      kind: locations.kind,
      isActive: locations.isActive,
      warehouseId: locations.warehouseId,
    })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), inArray(locations.id, ids)))
    .orderBy(asc(locations.id))
    .for('share');
}

export function lockItemsForPosting(
  exec: DbExecutor,
  orgId: string,
  ids: string[],
): Promise<Array<{ id: string; sku: string; isActive: boolean }>> {
  return exec
    .select({ id: items.id, sku: items.sku, isActive: items.isActive })
    .from(items)
    .where(and(eq(items.orgId, orgId), inArray(items.id, ids)))
    .orderBy(asc(items.id))
    .for('share');
}

export interface BalanceKey {
  locationId: string;
  itemId: string;
}

/**
 * Make sure a balance row exists for every key (first stock of an item in a bin), then lock
 * them all FOR UPDATE in (location_id, item_id) order. Every movement locks in this SAME order,
 * so two movements touching the same bins wait for each other instead of deadlocking.
 * `keys` must already be sorted that way.
 */
export async function lockBalances(
  exec: DbExecutor,
  orgId: string,
  keys: BalanceKey[],
): Promise<BalanceRow[]> {
  await exec
    .insert(inventoryBalances)
    .values(keys.map((k) => ({ orgId, ...k })))
    .onConflictDoNothing({
      target: [inventoryBalances.orgId, inventoryBalances.locationId, inventoryBalances.itemId],
    });
  return exec
    .select()
    .from(inventoryBalances)
    .where(
      and(
        eq(inventoryBalances.orgId, orgId),
        or(
          ...keys.map((k) =>
            and(
              eq(inventoryBalances.locationId, k.locationId),
              eq(inventoryBalances.itemId, k.itemId),
            ),
          ),
        ),
      ),
    )
    .orderBy(asc(inventoryBalances.locationId), asc(inventoryBalances.itemId))
    .for('update');
}

export async function insertLedgerEntries(
  exec: DbExecutor,
  rows: LedgerInsert[],
): Promise<LedgerRow[]> {
  return exec.insert(inventoryTransactions).values(rows).returning();
}

/** Write a locked balance row's new on-hand and allocated (posting and reservations only). */
export async function setBalance(
  exec: DbExecutor,
  orgId: string,
  balanceId: string,
  values: { onHand: number; allocated: number },
): Promise<void> {
  await exec
    .update(inventoryBalances)
    .set({ ...values, version: sql`${inventoryBalances.version} + 1` })
    .where(and(eq(inventoryBalances.orgId, orgId), eq(inventoryBalances.id, balanceId)));
}

// ------------------------------------------------------------------ balances (read)

export interface BalanceViewRow {
  id: string;
  warehouseId: string;
  warehouseCode: string;
  locationId: string;
  locationCode: string;
  locationPath: string;
  locationType: (typeof locations.$inferSelect)['type'];
  itemId: string;
  sku: string;
  itemName: string;
  onHand: number;
  allocated: number;
  updatedAt: Date;
}

/**
 * Blind counts (Phase 10 security review, M1). While a bin has an open COUNT task, people who
 * may not see expected quantities (no counts:approve) must not read its stock another way:
 * otherwise a counter could look up the balance and type it in, hiding any shrinkage. Their
 * balance and ledger queries leave such bins out until the counting is done.
 */
function notInOpenCount(orgId: string, locationId: AnyColumn): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM ${tasks} ct
     WHERE ct.org_id = ${orgId}
       AND ct.type = 'COUNT'
       AND ct.status IN ('OPEN', 'IN_PROGRESS')
       AND ct.from_location_id = ${locationId})`;
}

export interface BalanceFilter {
  /** Leave out bins that are being blind-counted (callers without counts:approve). */
  hideBinsInOpenCount?: boolean;
  q?: string | undefined;
  warehouseId?: string | undefined;
  /** Subtree: this location and everything under it (same warehouse, path prefix). */
  subtree?: { warehouseId: string; locationId: string; path: string } | undefined;
  itemId?: string | undefined;
  hideZero: boolean;
  cursor?: Cursor | undefined;
  limit: number;
}

/**
 * Stock list, sorted by (location code, balance id) for keyset paging. Joins are on indexed
 * composite keys; the subtree filter uses the text_pattern_ops path index from Phase 3.
 */
export function listBalances(
  exec: DbExecutor,
  orgId: string,
  f: BalanceFilter,
): Promise<BalanceViewRow[]> {
  let subtree: SQL | undefined;
  if (f.subtree) {
    subtree = and(
      eq(locations.warehouseId, f.subtree.warehouseId),
      or(
        eq(locations.id, f.subtree.locationId),
        sql`${locations.path} LIKE ${`${escapeLike(f.subtree.path)}/%`}`,
      ),
    );
  }
  return exec
    .select({
      id: inventoryBalances.id,
      warehouseId: locations.warehouseId,
      warehouseCode: warehouses.code,
      locationId: inventoryBalances.locationId,
      locationCode: locations.code,
      locationPath: locations.path,
      locationType: locations.type,
      itemId: inventoryBalances.itemId,
      sku: items.sku,
      itemName: items.name,
      onHand: inventoryBalances.onHand,
      allocated: inventoryBalances.allocated,
      updatedAt: inventoryBalances.updatedAt,
    })
    .from(inventoryBalances)
    .innerJoin(
      locations,
      and(
        eq(locations.orgId, inventoryBalances.orgId),
        eq(locations.id, inventoryBalances.locationId),
      ),
    )
    .innerJoin(
      warehouses,
      and(eq(warehouses.orgId, locations.orgId), eq(warehouses.id, locations.warehouseId)),
    )
    .innerJoin(
      items,
      and(eq(items.orgId, inventoryBalances.orgId), eq(items.id, inventoryBalances.itemId)),
    )
    .where(
      and(
        eq(inventoryBalances.orgId, orgId),
        f.warehouseId ? eq(locations.warehouseId, f.warehouseId) : undefined,
        subtree,
        f.itemId ? eq(inventoryBalances.itemId, f.itemId) : undefined,
        f.hideZero ? gt(inventoryBalances.onHand, 0) : undefined,
        f.hideBinsInOpenCount ? notInOpenCount(orgId, inventoryBalances.locationId) : undefined,
        containsAny(f.q, [items.sku, items.name, locations.code]),
        afterCursor(locations.code, inventoryBalances.id, f.cursor),
      ),
    )
    .orderBy(asc(locations.code), asc(inventoryBalances.id))
    .limit(f.limit + 1);
}

/** Units and bins holding stock at one location or of one item: used by master-data guards. */
export async function stockSummary(
  exec: DbExecutor,
  orgId: string,
  by: { locationId: string } | { itemId: string },
): Promise<{ units: number; bins: number }> {
  const [row] = await exec
    .select({
      units: sql<number>`coalesce(sum(${inventoryBalances.onHand}), 0)::int`,
      bins: sql<number>`count(*) filter (where ${inventoryBalances.onHand} > 0)::int`,
    })
    .from(inventoryBalances)
    .where(
      and(
        eq(inventoryBalances.orgId, orgId),
        'locationId' in by
          ? eq(inventoryBalances.locationId, by.locationId)
          : eq(inventoryBalances.itemId, by.itemId),
      ),
    );
  return { units: Number(row?.units ?? 0), bins: Number(row?.bins ?? 0) };
}

// ------------------------------------------------------------------ ledger (read)

export interface LedgerViewRow {
  id: string;
  movementId: string;
  type: LedgerRow['type'];
  warehouseCode: string;
  locationId: string;
  locationCode: string;
  itemId: string;
  sku: string;
  itemName: string;
  qtyDelta: number;
  balanceAfter: number;
  reason: LedgerRow['reason'];
  note: string | null;
  reference: string | null;
  userId: string | null;
  userName: string | null;
  createdAt: Date;
  /** created_at as PostgreSQL text: full microsecond precision for the cursor (a JS Date has ms). */
  createdAtText: string;
}

export interface LedgerCursor {
  createdAt: string;
  id: string;
}

export interface LedgerFilter {
  /** Leave out bins that are being blind-counted: balanceAfter would reveal the stock. */
  hideBinsInOpenCount?: boolean;
  itemId?: string | undefined;
  locationId?: string | undefined;
  movementId?: string | undefined;
  type?: LedgerRow['type'] | undefined;
  from?: string | undefined;
  to?: string | undefined;
  cursor?: LedgerCursor | undefined;
  limit: number;
}

/** Newest first: ORDER BY created_at DESC, id DESC, served by the (org, …, created_at, id) indexes. */
export function listLedger(
  exec: DbExecutor,
  orgId: string,
  f: LedgerFilter,
): Promise<LedgerViewRow[]> {
  const t = inventoryTransactions;
  return exec
    .select({
      id: t.id,
      movementId: t.movementId,
      type: t.type,
      warehouseCode: warehouses.code,
      locationId: t.locationId,
      locationCode: locations.code,
      itemId: t.itemId,
      sku: items.sku,
      itemName: items.name,
      qtyDelta: t.qtyDelta,
      balanceAfter: t.balanceAfter,
      reason: t.reason,
      note: t.note,
      reference: t.reference,
      userId: t.createdBy,
      userName: users.displayName,
      createdAt: t.createdAt,
      createdAtText: sql<string>`${t.createdAt}::text`,
    })
    .from(t)
    .innerJoin(locations, and(eq(locations.orgId, t.orgId), eq(locations.id, t.locationId)))
    .innerJoin(
      warehouses,
      and(eq(warehouses.orgId, locations.orgId), eq(warehouses.id, locations.warehouseId)),
    )
    .innerJoin(items, and(eq(items.orgId, t.orgId), eq(items.id, t.itemId)))
    .leftJoin(users, eq(users.id, t.createdBy))
    .where(
      and(
        eq(t.orgId, orgId),
        f.itemId ? eq(t.itemId, f.itemId) : undefined,
        f.locationId ? eq(t.locationId, f.locationId) : undefined,
        f.movementId ? eq(t.movementId, f.movementId) : undefined,
        f.type ? eq(t.type, f.type) : undefined,
        f.hideBinsInOpenCount ? notInOpenCount(orgId, t.locationId) : undefined,
        f.from ? sql`${t.createdAt} >= ${f.from}::timestamptz` : undefined,
        f.to ? sql`${t.createdAt} < ${f.to}::timestamptz` : undefined,
        f.cursor
          ? sql`(${t.createdAt}, ${t.id}) < (${f.cursor.createdAt}::timestamptz, ${f.cursor.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(t.createdAt), desc(t.id))
    .limit(f.limit + 1);
}

// ------------------------------------------------------------------ reconciliation

export interface ReconcileMismatchRow {
  locationId: string;
  itemId: string;
  locationCode: string | null;
  sku: string | null;
  ledgerSum: number;
  onHand: number;
}

/**
 * ADR-0005's safety net: SUM(ledger) per bin × item vs the balance row. A FULL JOIN also finds
 * ledger rows without a balance and balances without ledger rows. One pass over the tenant's
 * ledger: fine for a demo tenant; at scale it runs per partition or incrementally (handbook 07 §3).
 */
export async function findReconcileMismatches(
  exec: DbExecutor,
  orgId: string,
): Promise<{ balancesChecked: number; mismatches: ReconcileMismatchRow[] }> {
  const result = await exec.execute<{
    location_id: string;
    item_id: string;
    location_code: string | null;
    sku: string | null;
    ledger_sum: string;
    on_hand: string;
  }>(sql`
    WITH ledger AS (
      SELECT location_id, item_id, SUM(qty_delta)::bigint AS total
      FROM inventory_transactions WHERE org_id = ${orgId}
      GROUP BY location_id, item_id
    ), bal AS (
      SELECT location_id, item_id, on_hand FROM inventory_balances WHERE org_id = ${orgId}
    )
    SELECT COALESCE(b.location_id, l.location_id) AS location_id,
           COALESCE(b.item_id, l.item_id)         AS item_id,
           loc.code AS location_code, i.sku,
           COALESCE(l.total, 0)::text AS ledger_sum,
           COALESCE(b.on_hand, 0)::text AS on_hand
    FROM bal b
    FULL JOIN ledger l ON l.location_id = b.location_id AND l.item_id = b.item_id
    LEFT JOIN locations loc ON loc.org_id = ${orgId} AND loc.id = COALESCE(b.location_id, l.location_id)
    LEFT JOIN items i ON i.org_id = ${orgId} AND i.id = COALESCE(b.item_id, l.item_id)
    WHERE COALESCE(l.total, 0) <> COALESCE(b.on_hand, 0)
    ORDER BY location_code, sku
  `);
  const [count] = await exec
    .select({ n: sql<number>`count(*)::int` })
    .from(inventoryBalances)
    .where(eq(inventoryBalances.orgId, orgId));
  return {
    balancesChecked: Number(count?.n ?? 0),
    mismatches: result.rows.map((r) => ({
      locationId: r.location_id,
      itemId: r.item_id,
      locationCode: r.location_code,
      sku: r.sku,
      ledgerSum: Number(r.ledger_sum),
      onHand: Number(r.on_hand),
    })),
  };
}

/** Has this organization ever posted stock? (The demo seed only adds opening stock once.) */
export async function hasAnyLedgerEntry(exec: DbExecutor, orgId: string): Promise<boolean> {
  const rows = await exec
    .select({ id: inventoryTransactions.id })
    .from(inventoryTransactions)
    .where(eq(inventoryTransactions.orgId, orgId))
    .limit(1);
  return rows.length > 0;
}
