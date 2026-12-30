import { and, asc, desc, eq, inArray, isNull, lt, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbExecutor } from '../../db/client.js';
import {
  asnLines,
  asns,
  items,
  locations,
  partners,
  receiptLines,
  tasks,
  users,
  warehouses,
} from '../../db/schema/index.js';
import { containsAny } from '../../lib/search.js';

/**
 * SQL for the inbound module. Every query filters by org_id (ADR-0006). Stock is never
 * written here: receipts post through inventory.posting.ts and only LINK to the movement.
 */

export type AsnRow = typeof asns.$inferSelect;
export type AsnInsert = typeof asns.$inferInsert;
export type AsnLineRow = typeof asnLines.$inferSelect;
export type ReceiptLineRow = typeof receiptLines.$inferSelect;

// ------------------------------------------------------------------ ASN header

/**
 * Columns of the list / detail header. The totals are correlated sub-queries: each runs on
 * the (asn_id …) indexes for ONE ASN, so a page of 25 costs 25 tiny index lookups — no
 * GROUP BY over the whole table, and no stored counters that could drift from the lines.
 */
const dock = alias(locations, 'dock');
const summaryColumns = {
  id: asns.id,
  asnNumber: asns.asnNumber,
  status: asns.status,
  supplierId: asns.supplierId,
  supplierCode: partners.code,
  supplierName: partners.name,
  warehouseId: asns.warehouseId,
  warehouseCode: warehouses.code,
  expectedDate: asns.expectedDate,
  version: asns.version,
  createdAt: asns.createdAt,
  updatedAt: asns.updatedAt,
  lineCount: sql<number>`(select count(*)::int from ${asnLines} l
    where l.org_id = ${asns.orgId} and l.asn_id = ${asns.id})`,
  expectedTotal: sql<number>`(select coalesce(sum(l.expected_qty), 0)::int from ${asnLines} l
    where l.org_id = ${asns.orgId} and l.asn_id = ${asns.id})`,
  receivedTotal: sql<number>`(select coalesce(sum(r.qty), 0)::int from ${receiptLines} r
    where r.org_id = ${asns.orgId} and r.asn_id = ${asns.id} and r.voided_at is null)`,
};
export type AsnSummaryRow = Awaited<ReturnType<typeof listAsns>>[number];

export interface AsnListFilter {
  q?: string | undefined;
  status?: AsnRow['status'] | undefined;
  supplierId?: string | undefined;
  warehouseId?: string | undefined;
  /** Keyset: only ASNs created before this id (UUIDv7 = time order). */
  beforeId?: string | undefined;
  limit: number;
}

export function listAsns(exec: DbExecutor, orgId: string, f: AsnListFilter) {
  const where: (SQL | undefined)[] = [
    eq(asns.orgId, orgId),
    f.status ? eq(asns.status, f.status) : undefined,
    f.supplierId ? eq(asns.supplierId, f.supplierId) : undefined,
    f.warehouseId ? eq(asns.warehouseId, f.warehouseId) : undefined,
    f.beforeId ? lt(asns.id, f.beforeId) : undefined,
    containsAny(f.q, [asns.asnNumber, partners.code, partners.name]),
  ];
  return exec
    .select(summaryColumns)
    .from(asns)
    .innerJoin(partners, eq(partners.id, asns.supplierId))
    .innerJoin(warehouses, eq(warehouses.id, asns.warehouseId))
    .where(and(...where))
    .orderBy(desc(asns.id))
    .limit(f.limit + 1);
}

export async function findAsnView(exec: DbExecutor, orgId: string, id: string) {
  const [row] = await exec
    .select({
      ...summaryColumns,
      notes: asns.notes,
      carrier: asns.carrier,
      trailerNo: asns.trailerNo,
      dockLocationId: asns.dockLocationId,
      dockCode: dock.code,
      arrivedAt: asns.arrivedAt,
      receivedAt: asns.receivedAt,
      closedAt: asns.closedAt,
      cancelledAt: asns.cancelledAt,
    })
    .from(asns)
    .innerJoin(partners, eq(partners.id, asns.supplierId))
    .innerJoin(warehouses, eq(warehouses.id, asns.warehouseId))
    .leftJoin(dock, eq(dock.id, asns.dockLocationId))
    .where(and(eq(asns.orgId, orgId), eq(asns.id, id)));
  return row;
}
export type AsnViewRow = NonNullable<Awaited<ReturnType<typeof findAsnView>>>;

/**
 * The plain row. Every command on an ASN takes `lock: true` (SELECT … FOR UPDATE): the ASN is
 * the first lock in the inbound lock order (ASN → task → postMovement's bins/items/balances,
 * ADR-0018), so two people receiving on one ASN queue up instead of racing.
 */
export async function findAsn(
  exec: DbExecutor,
  orgId: string,
  id: string,
  lock = false,
): Promise<AsnRow | undefined> {
  const query = exec
    .select()
    .from(asns)
    .where(and(eq(asns.orgId, orgId), eq(asns.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export async function insertAsn(exec: DbExecutor, values: AsnInsert): Promise<AsnRow> {
  const [row] = await exec.insert(asns).values(values).returning();
  return row!;
}

/** Update + version bump in one statement. */
export async function updateAsn(
  exec: DbExecutor,
  orgId: string,
  id: string,
  patch: Partial<AsnInsert>,
): Promise<AsnRow> {
  const [row] = await exec
    .update(asns)
    .set({ ...patch, version: sql`${asns.version} + 1` })
    .where(and(eq(asns.orgId, orgId), eq(asns.id, id)))
    .returning();
  return row!;
}

// ------------------------------------------------------------------ ASN lines

export async function replaceAsnLines(
  exec: DbExecutor,
  orgId: string,
  asnId: string,
  lines: Array<{ itemId: string; expectedQty: number }>,
): Promise<void> {
  // Only legal while OPEN, when no receipt line can point at the old lines yet.
  await exec.delete(asnLines).where(and(eq(asnLines.orgId, orgId), eq(asnLines.asnId, asnId)));
  await exec.insert(asnLines).values(
    lines.map((l, i) => ({
      orgId,
      asnId,
      lineNo: i + 1,
      itemId: l.itemId,
      expectedQty: l.expectedQty,
    })),
  );
}

/** Lines with item details and what has been received so far (voided receipts excluded). */
export function listAsnLinesView(exec: DbExecutor, orgId: string, asnId: string) {
  const received = (condition: 'GOOD' | 'DAMAGED') =>
    sql<number>`(select coalesce(sum(r.qty), 0)::int from ${receiptLines} r
      where r.org_id = ${asnLines.orgId} and r.asn_line_id = ${asnLines.id}
        and r.condition = ${condition} and r.voided_at is null)`;
  return exec
    .select({
      id: asnLines.id,
      lineNo: asnLines.lineNo,
      itemId: asnLines.itemId,
      sku: items.sku,
      itemName: items.name,
      expectedQty: asnLines.expectedQty,
      receivedGood: received('GOOD'),
      receivedDamaged: received('DAMAGED'),
    })
    .from(asnLines)
    .innerJoin(items, eq(items.id, asnLines.itemId))
    .where(and(eq(asnLines.orgId, orgId), eq(asnLines.asnId, asnId)))
    .orderBy(asc(asnLines.lineNo));
}
export type AsnLineViewRow = Awaited<ReturnType<typeof listAsnLinesView>>[number];

export async function findAsnLineByItem(
  exec: DbExecutor,
  orgId: string,
  asnId: string,
  itemId: string,
): Promise<AsnLineRow | undefined> {
  const [row] = await exec
    .select()
    .from(asnLines)
    .where(and(eq(asnLines.orgId, orgId), eq(asnLines.asnId, asnId), eq(asnLines.itemId, itemId)));
  return row;
}

// ------------------------------------------------------------------ receipt lines

export async function insertReceiptLine(
  exec: DbExecutor,
  values: typeof receiptLines.$inferInsert,
): Promise<ReceiptLineRow> {
  const [row] = await exec.insert(receiptLines).values(values).returning();
  return row!;
}

export async function findReceiptLine(
  exec: DbExecutor,
  orgId: string,
  asnId: string,
  id: string,
): Promise<ReceiptLineRow | undefined> {
  const [row] = await exec
    .select()
    .from(receiptLines)
    .where(
      and(eq(receiptLines.orgId, orgId), eq(receiptLines.asnId, asnId), eq(receiptLines.id, id)),
    );
  return row;
}

export async function markReceiptVoided(
  exec: DbExecutor,
  orgId: string,
  id: string,
  values: { voidedBy: string; voidMovementId: string },
): Promise<void> {
  await exec
    .update(receiptLines)
    .set({ voidedAt: sql`now()`, ...values })
    .where(
      and(eq(receiptLines.orgId, orgId), eq(receiptLines.id, id), isNull(receiptLines.voidedAt)),
    );
}

const receiver = alias(users, 'receiver');
const voider = alias(users, 'voider');

export function listReceiptLinesView(exec: DbExecutor, orgId: string, asnId: string) {
  return exec
    .select({
      id: receiptLines.id,
      asnLineId: receiptLines.asnLineId,
      itemId: receiptLines.itemId,
      sku: items.sku,
      qty: receiptLines.qty,
      condition: receiptLines.condition,
      locationId: receiptLines.locationId,
      locationCode: locations.code,
      movementId: receiptLines.movementId,
      note: receiptLines.note,
      receivedBy: receiver.displayName,
      createdAt: receiptLines.createdAt,
      voidedAt: receiptLines.voidedAt,
      voidedBy: voider.displayName,
    })
    .from(receiptLines)
    .innerJoin(items, eq(items.id, receiptLines.itemId))
    .innerJoin(locations, eq(locations.id, receiptLines.locationId))
    .leftJoin(receiver, eq(receiver.id, receiptLines.receivedBy))
    .leftJoin(voider, eq(voider.id, receiptLines.voidedBy))
    .where(and(eq(receiptLines.orgId, orgId), eq(receiptLines.asnId, asnId)))
    .orderBy(asc(receiptLines.id));
}
export type ReceiptLineViewRow = Awaited<ReturnType<typeof listReceiptLinesView>>[number];

/**
 * GOOD stock received on the ASN and not voided, per item and bin: what putaway must move.
 * (DAMAGED stock went to QUARANTINE and stays there.)
 */
export function goodStockToPutAway(exec: DbExecutor, orgId: string, asnId: string) {
  return exec
    .select({
      itemId: receiptLines.itemId,
      locationId: receiptLines.locationId,
      qty: sql<number>`sum(${receiptLines.qty})::int`,
      homeLocationId: items.homeLocationId,
    })
    .from(receiptLines)
    .innerJoin(items, eq(items.id, receiptLines.itemId))
    .where(
      and(
        eq(receiptLines.orgId, orgId),
        eq(receiptLines.asnId, asnId),
        eq(receiptLines.condition, 'GOOD'),
        isNull(receiptLines.voidedAt),
      ),
    )
    .groupBy(receiptLines.itemId, receiptLines.locationId, items.homeLocationId)
    .orderBy(asc(receiptLines.itemId));
}

// ------------------------------------------------------------------ master data used by inbound

export function findItemsByIds(exec: DbExecutor, orgId: string, ids: string[]) {
  return exec
    .select({ id: items.id, sku: items.sku, isActive: items.isActive })
    .from(items)
    .where(and(eq(items.orgId, orgId), inArray(items.id, ids)));
}

/**
 * The warehouse's quarantine bin: the first active BIN of type QUARANTINE by code. A site with
 * several cages can refine this later (per zone, per supplier); the rule lives in one place.
 */
export async function findQuarantineBin(exec: DbExecutor, orgId: string, warehouseId: string) {
  const [row] = await exec
    .select({ id: locations.id, code: locations.code })
    .from(locations)
    .where(
      and(
        eq(locations.orgId, orgId),
        eq(locations.warehouseId, warehouseId),
        eq(locations.kind, 'BIN'),
        eq(locations.type, 'QUARANTINE'),
        eq(locations.isActive, true),
      ),
    )
    .orderBy(asc(locations.code))
    .limit(1);
  return row;
}

/** Active storage bins among `ids` (used to keep a home bin as suggestion only if usable). */
export async function usableStorageBins(
  exec: DbExecutor,
  orgId: string,
  warehouseId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await exec
    .select({ id: locations.id })
    .from(locations)
    .where(
      and(
        eq(locations.orgId, orgId),
        eq(locations.warehouseId, warehouseId),
        inArray(locations.id, ids),
        eq(locations.kind, 'BIN'),
        eq(locations.type, 'STORAGE'),
        eq(locations.isActive, true),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

// ------------------------------------------------------------------ tasks of an ASN

export async function asnTaskCounts(exec: DbExecutor, orgId: string, asnId: string) {
  const [row] = await exec
    .select({
      open: sql<number>`count(*) filter (where ${tasks.status} in ('OPEN','IN_PROGRESS'))::int`,
      done: sql<number>`count(*) filter (where ${tasks.status} = 'DONE')::int`,
    })
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), eq(tasks.asnId, asnId)));
  return { open: row?.open ?? 0, done: row?.done ?? 0 };
}
