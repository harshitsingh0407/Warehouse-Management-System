import { and, asc, desc, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbExecutor } from '../../db/client.js';
import {
  allocations,
  countLines,
  counts,
  inventoryBalances,
  items,
  locations,
  orders,
  tasks,
  users,
  warehouses,
} from '../../db/schema/index.js';
import { containsAny } from '../../lib/search.js';

/**
 * SQL for cycle counts (Phase 7, ADR-0022). Every query filters by org_id (ADR-0006). Stock is
 * never written here: approval goes through postMovement() like every other stock change.
 */

export type CountRow = typeof counts.$inferSelect;
export type CountInsert = typeof counts.$inferInsert;
export type CountLineRow = typeof countLines.$inferSelect;
export type CountLineInsert = typeof countLines.$inferInsert;

const creator = alias(users, 'creator');
const approver = alias(users, 'approver');

// ------------------------------------------------------------------ count header

/**
 * Bins of a count = distinct bins of its COUNT tasks. A bin is "counted" when its LATEST task
 * (highest id: a recount adds a newer one) is DONE.
 */
const summaryColumns = {
  id: counts.id,
  countNumber: counts.countNumber,
  status: counts.status,
  warehouseId: counts.warehouseId,
  warehouseCode: warehouses.code,
  createdBy: creator.displayName,
  version: counts.version,
  createdAt: counts.createdAt,
  updatedAt: counts.updatedAt,
  binCount: sql<number>`(select count(distinct t.from_location_id)::int from ${tasks} t
    where t.org_id = ${counts.orgId} and t.count_id = ${counts.id})`,
  countedBins: sql<number>`(select count(*)::int from ${tasks} t
    where t.org_id = ${counts.orgId} and t.count_id = ${counts.id} and t.status = 'DONE'
      and not exists (select 1 from ${tasks} t2
        where t2.org_id = t.org_id and t2.count_id = t.count_id
          and t2.from_location_id = t.from_location_id and t2.id > t.id))`,
};
export type CountSummaryRow = Awaited<ReturnType<typeof listCounts>>[number];

export interface CountListFilter {
  q?: string | undefined;
  status?: CountRow['status'] | undefined;
  warehouseId?: string | undefined;
  beforeId?: string | undefined;
  limit: number;
}

export function listCounts(exec: DbExecutor, orgId: string, f: CountListFilter) {
  return exec
    .select(summaryColumns)
    .from(counts)
    .innerJoin(warehouses, eq(warehouses.id, counts.warehouseId))
    .leftJoin(creator, eq(creator.id, counts.createdBy))
    .where(
      and(
        eq(counts.orgId, orgId),
        f.status ? eq(counts.status, f.status) : undefined,
        f.warehouseId ? eq(counts.warehouseId, f.warehouseId) : undefined,
        f.beforeId ? lt(counts.id, f.beforeId) : undefined,
        containsAny(f.q, [counts.countNumber]),
      ),
    )
    .orderBy(desc(counts.id))
    .limit(f.limit + 1);
}

export async function findCountView(exec: DbExecutor, orgId: string, id: string) {
  const [row] = await exec
    .select({
      ...summaryColumns,
      notes: counts.notes,
      reviewAt: counts.reviewAt,
      closedAt: counts.closedAt,
      cancelledAt: counts.cancelledAt,
      approvedBy: approver.displayName,
    })
    .from(counts)
    .innerJoin(warehouses, eq(warehouses.id, counts.warehouseId))
    .leftJoin(creator, eq(creator.id, counts.createdBy))
    .leftJoin(approver, eq(approver.id, counts.approvedBy))
    .where(and(eq(counts.orgId, orgId), eq(counts.id, id)));
  return row;
}

/**
 * The plain row; commands pass `lock: true`. The count is the FIRST lock of every count command
 * and of completing a COUNT task: count → task → balances (ADR-0022).
 */
export async function findCount(
  exec: DbExecutor,
  orgId: string,
  id: string,
  lock = false,
): Promise<CountRow | undefined> {
  const query = exec
    .select()
    .from(counts)
    .where(and(eq(counts.orgId, orgId), eq(counts.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export async function insertCount(exec: DbExecutor, values: CountInsert): Promise<CountRow> {
  const [row] = await exec.insert(counts).values(values).returning();
  return row!;
}

export async function updateCount(
  exec: DbExecutor,
  orgId: string,
  id: string,
  patch: Partial<CountInsert>,
): Promise<CountRow> {
  const [row] = await exec
    .update(counts)
    .set({ ...patch, version: sql`${counts.version} + 1` })
    .where(and(eq(counts.orgId, orgId), eq(counts.id, id)))
    .returning();
  return row!;
}

/**
 * Serialize count creation within one organization for the rest of the transaction.
 *
 * Why: "is this bin already in an open count?" is a read, and two managers creating counts for
 * the same bin at the same moment would both read "no". A transaction-scoped advisory lock (a
 * named lock that is not a row) makes the second creator wait until the first commits; then it
 * sees the first count's tasks. Only count creation in the same organization waits; nothing else
 * takes this lock. It is released automatically at COMMIT / ROLLBACK.
 */
export async function lockCountCreation(exec: DbExecutor, orgId: string): Promise<void> {
  await exec.execute(sql`select pg_advisory_xact_lock(hashtext(${`counts:create:${orgId}`}))`);
}

/** Bins of `locationIds` that are already in a count that is still COUNTING or in REVIEW. */
export function binsInOpenCounts(exec: DbExecutor, orgId: string, locationIds: string[]) {
  return exec
    .selectDistinct({
      locationId: tasks.fromLocationId,
      code: locations.code,
      countNumber: counts.countNumber,
    })
    .from(tasks)
    .innerJoin(counts, and(eq(counts.orgId, tasks.orgId), eq(counts.id, tasks.countId)))
    .innerJoin(locations, eq(locations.id, tasks.fromLocationId))
    .where(
      and(
        eq(tasks.orgId, orgId),
        eq(tasks.type, 'COUNT'),
        inArray(tasks.fromLocationId, locationIds),
        inArray(counts.status, ['COUNTING', 'REVIEW']),
      ),
    );
}

// ------------------------------------------------------------------ bins and lines

/** Every COUNT task of the count, oldest first (attempt order per bin), with bin codes. */
export function listCountTasks(exec: DbExecutor, orgId: string, countId: string) {
  return exec
    .select({
      id: tasks.id,
      locationId: tasks.fromLocationId,
      code: locations.code,
      status: tasks.status,
      assignedTo: tasks.assignedTo,
      assigneeName: users.displayName,
      completedAt: tasks.completedAt,
    })
    .from(tasks)
    .innerJoin(locations, eq(locations.id, tasks.fromLocationId))
    .leftJoin(users, eq(users.id, tasks.assignedTo))
    .where(and(eq(tasks.orgId, orgId), eq(tasks.countId, countId)))
    .orderBy(asc(tasks.id));
}
export type CountTaskRow = Awaited<ReturnType<typeof listCountTasks>>[number];

/** How many COUNT tasks this bin has had in this count: the attempt number of the latest. */
export async function countAttempts(
  exec: DbExecutor,
  orgId: string,
  countId: string,
  locationId: string,
): Promise<number> {
  const [row] = await exec
    .select({ n: sql<number>`count(*)::int` })
    .from(tasks)
    .where(
      and(eq(tasks.orgId, orgId), eq(tasks.countId, countId), eq(tasks.fromLocationId, locationId)),
    );
  return row?.n ?? 0;
}

export function listCountLinesView(exec: DbExecutor, orgId: string, countId: string) {
  return exec
    .select({
      id: countLines.id,
      locationId: countLines.locationId,
      attempt: countLines.attempt,
      itemId: countLines.itemId,
      sku: items.sku,
      itemName: items.name,
      expectedQty: countLines.expectedQty,
      countedQty: countLines.countedQty,
      status: countLines.status,
      countedBy: countLines.countedBy,
      movementId: countLines.movementId,
    })
    .from(countLines)
    .innerJoin(items, eq(items.id, countLines.itemId))
    .where(and(eq(countLines.orgId, orgId), eq(countLines.countId, countId)))
    .orderBy(asc(countLines.locationId), desc(countLines.attempt), asc(items.sku));
}
export type CountLineViewRow = Awaited<ReturnType<typeof listCountLinesView>>[number];

export async function insertCountLines(exec: DbExecutor, rows: CountLineInsert[]): Promise<void> {
  if (rows.length === 0) return;
  await exec.insert(countLines).values(rows);
}

/** Lines waiting for review (status COUNTED), optionally only for some bins. */
export function listOpenCountLines(
  exec: DbExecutor,
  orgId: string,
  countId: string,
  locationIds?: string[],
): Promise<CountLineRow[]> {
  return exec
    .select()
    .from(countLines)
    .where(
      and(
        eq(countLines.orgId, orgId),
        eq(countLines.countId, countId),
        eq(countLines.status, 'COUNTED'),
        locationIds ? inArray(countLines.locationId, locationIds) : undefined,
      ),
    )
    .orderBy(asc(countLines.locationId), asc(countLines.itemId));
}

export async function setCountLineStatus(
  exec: DbExecutor,
  orgId: string,
  ids: string[],
  patch: Pick<CountLineInsert, 'status'> &
    Partial<Pick<CountLineInsert, 'approvedBy' | 'approvedAt' | 'movementId'>>,
): Promise<void> {
  if (ids.length === 0) return;
  await exec
    .update(countLines)
    .set(patch)
    .where(and(eq(countLines.orgId, orgId), inArray(countLines.id, ids)));
}

export async function cancelOpenCountTasks(
  exec: DbExecutor,
  orgId: string,
  countId: string,
): Promise<number> {
  const rows = await exec
    .update(tasks)
    .set({ status: 'CANCELLED', version: sql`${tasks.version} + 1` })
    .where(
      and(
        eq(tasks.orgId, orgId),
        eq(tasks.countId, countId),
        inArray(tasks.status, ['OPEN', 'IN_PROGRESS']),
      ),
    )
    .returning({ id: tasks.id });
  return rows.length;
}

// ------------------------------------------------------------------ stock in counted bins

/**
 * Items with stock in these bins right now (on hand > 0), read WITHOUT locks. Callers use the
 * result only to decide WHICH balance rows to lock, then trust the locked values.
 */
export function itemsInBins(exec: DbExecutor, orgId: string, locationIds: string[]) {
  return exec
    .select({ locationId: inventoryBalances.locationId, itemId: inventoryBalances.itemId })
    .from(inventoryBalances)
    .where(
      and(
        eq(inventoryBalances.orgId, orgId),
        inArray(inventoryBalances.locationId, locationIds),
        gt(inventoryBalances.onHand, 0),
      ),
    );
}

/** Orders holding a reservation on this bin × item (to name them in an error message). */
export function ordersReserving(
  exec: DbExecutor,
  orgId: string,
  locationId: string,
  itemId: string,
) {
  return exec
    .selectDistinct({ orderNumber: orders.orderNumber })
    .from(allocations)
    .innerJoin(orders, and(eq(orders.orgId, allocations.orgId), eq(orders.id, allocations.orderId)))
    .where(
      and(
        eq(allocations.orgId, orgId),
        eq(allocations.locationId, locationId),
        eq(allocations.itemId, itemId),
        eq(allocations.status, 'ACTIVE'),
      ),
    )
    .orderBy(asc(orders.orderNumber));
}
