import { and, asc, desc, eq, gt, inArray, lt, sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../../db/client.js';
import {
  allocations,
  inventoryBalances,
  items,
  locations,
  orderLines,
  orders,
  partners,
  shipments,
  tasks,
  users,
  warehouses,
} from '../../db/schema/index.js';
import { containsAny } from '../../lib/search.js';

/**
 * SQL for the outbound module. Every query filters by org_id (ADR-0006). Stock and
 * reservations are never written here: they go through inventory.posting.ts (postMovement /
 * reserveStock); this module only records WHICH order a reservation or movement belongs to.
 */

export type OrderRow = typeof orders.$inferSelect;
export type OrderInsert = typeof orders.$inferInsert;
export type OrderLineRow = typeof orderLines.$inferSelect;
export type AllocationRow = typeof allocations.$inferSelect;
export type AllocationInsert = typeof allocations.$inferInsert;

/** Allocations that still hold units for the order (released ones gave them back). */
const HELD = sql`('ACTIVE','PICKED','SHIPPED')`;

// ------------------------------------------------------------------ order header

/**
 * Columns of the list / detail header. Totals are correlated sub-queries over the
 * (order_id …) indexes of ONE order: a page of 25 orders = 50 tiny index lookups.
 */
const summaryColumns = {
  id: orders.id,
  orderNumber: orders.orderNumber,
  status: orders.status,
  customerId: orders.customerId,
  customerCode: partners.code,
  customerName: partners.name,
  warehouseId: orders.warehouseId,
  warehouseCode: warehouses.code,
  shipBy: orders.shipBy,
  version: orders.version,
  createdAt: orders.createdAt,
  updatedAt: orders.updatedAt,
  lineCount: sql<number>`(select count(*)::int from ${orderLines} l
    where l.org_id = ${orders.orgId} and l.order_id = ${orders.id})`,
  orderedTotal: sql<number>`(select coalesce(sum(l.ordered_qty), 0)::int from ${orderLines} l
    where l.org_id = ${orders.orgId} and l.order_id = ${orders.id})`,
  allocatedTotal: sql<number>`(select coalesce(sum(a.qty), 0)::int from ${allocations} a
    where a.org_id = ${orders.orgId} and a.order_id = ${orders.id} and a.status in ${HELD})`,
};
export type OrderSummaryRow = Awaited<ReturnType<typeof listOrders>>[number];

export interface OrderListFilter {
  q?: string | undefined;
  status?: OrderRow['status'] | undefined;
  customerId?: string | undefined;
  warehouseId?: string | undefined;
  beforeId?: string | undefined;
  limit: number;
}

export function listOrders(exec: DbExecutor, orgId: string, f: OrderListFilter) {
  return exec
    .select(summaryColumns)
    .from(orders)
    .innerJoin(partners, eq(partners.id, orders.customerId))
    .innerJoin(warehouses, eq(warehouses.id, orders.warehouseId))
    .where(
      and(
        eq(orders.orgId, orgId),
        f.status ? eq(orders.status, f.status) : undefined,
        f.customerId ? eq(orders.customerId, f.customerId) : undefined,
        f.warehouseId ? eq(orders.warehouseId, f.warehouseId) : undefined,
        f.beforeId ? lt(orders.id, f.beforeId) : undefined,
        containsAny(f.q, [orders.orderNumber, partners.code, partners.name]),
      ),
    )
    .orderBy(desc(orders.id))
    .limit(f.limit + 1);
}

export async function findOrderView(exec: DbExecutor, orgId: string, id: string) {
  const [row] = await exec
    .select({
      ...summaryColumns,
      notes: orders.notes,
      allocatedAt: orders.allocatedAt,
      releasedAt: orders.releasedAt,
      pickedAt: orders.pickedAt,
      shippedAt: orders.shippedAt,
      cancelledAt: orders.cancelledAt,
    })
    .from(orders)
    .innerJoin(partners, eq(partners.id, orders.customerId))
    .innerJoin(warehouses, eq(warehouses.id, orders.warehouseId))
    .where(and(eq(orders.orgId, orgId), eq(orders.id, id)));
  return row;
}

/**
 * The plain row; commands pass `lock: true` (SELECT … FOR UPDATE). The order is the FIRST lock
 * of the outbound lock order: order → task → balances (ADR-0021).
 */
export async function findOrder(
  exec: DbExecutor,
  orgId: string,
  id: string,
  lock = false,
): Promise<OrderRow | undefined> {
  const query = exec
    .select()
    .from(orders)
    .where(and(eq(orders.orgId, orgId), eq(orders.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export async function insertOrder(exec: DbExecutor, values: OrderInsert): Promise<OrderRow> {
  const [row] = await exec.insert(orders).values(values).returning();
  return row!;
}

/** Update + version bump in one statement. */
export async function updateOrder(
  exec: DbExecutor,
  orgId: string,
  id: string,
  patch: Partial<OrderInsert>,
): Promise<OrderRow> {
  const [row] = await exec
    .update(orders)
    .set({ ...patch, version: sql`${orders.version} + 1` })
    .where(and(eq(orders.orgId, orgId), eq(orders.id, id)))
    .returning();
  return row!;
}

// ------------------------------------------------------------------ order lines

export async function replaceOrderLines(
  exec: DbExecutor,
  orgId: string,
  orderId: string,
  lines: Array<{ itemId: string; qty: number }>,
): Promise<void> {
  // Only legal while OPEN, when no allocation can point at the old lines yet.
  await exec
    .delete(orderLines)
    .where(and(eq(orderLines.orgId, orgId), eq(orderLines.orderId, orderId)));
  await exec.insert(orderLines).values(
    lines.map((l, i) => ({
      orgId,
      orderId,
      lineNo: i + 1,
      itemId: l.itemId,
      orderedQty: l.qty,
    })),
  );
}

/** Lines with item details and allocated / picked / shipped totals from the allocations. */
export function listOrderLinesView(exec: DbExecutor, orgId: string, orderId: string) {
  const sumWhere = (statuses: SQL) =>
    sql<number>`(select coalesce(sum(a.qty), 0)::int from ${allocations} a
      where a.org_id = ${orderLines.orgId} and a.order_line_id = ${orderLines.id}
        and a.status in ${statuses})`;
  return exec
    .select({
      id: orderLines.id,
      lineNo: orderLines.lineNo,
      itemId: orderLines.itemId,
      sku: items.sku,
      itemName: items.name,
      uom: items.uom,
      homeLocationId: items.homeLocationId,
      orderedQty: orderLines.orderedQty,
      allocatedQty: sumWhere(HELD),
      pickedQty: sumWhere(sql`('PICKED','SHIPPED')`),
      shippedQty: sumWhere(sql`('SHIPPED')`),
    })
    .from(orderLines)
    .innerJoin(items, eq(items.id, orderLines.itemId))
    .where(and(eq(orderLines.orgId, orgId), eq(orderLines.orderId, orderId)))
    .orderBy(asc(orderLines.lineNo));
}
export type OrderLineViewRow = Awaited<ReturnType<typeof listOrderLinesView>>[number];

// ------------------------------------------------------------------ allocations

export async function insertAllocations(
  exec: DbExecutor,
  rows: AllocationInsert[],
): Promise<AllocationRow[]> {
  if (rows.length === 0) return [];
  return exec.insert(allocations).values(rows).returning();
}

export function listAllocations(
  exec: DbExecutor,
  orgId: string,
  orderId: string,
  statuses: AllocationRow['status'][],
): Promise<AllocationRow[]> {
  return exec
    .select()
    .from(allocations)
    .where(
      and(
        eq(allocations.orgId, orgId),
        eq(allocations.orderId, orderId),
        inArray(allocations.status, statuses),
      ),
    )
    .orderBy(asc(allocations.id));
}

export async function setAllocationStatus(
  exec: DbExecutor,
  orgId: string,
  ids: string[],
  status: AllocationRow['status'],
): Promise<void> {
  if (ids.length === 0) return;
  await exec
    .update(allocations)
    .set({ status, updatedAt: sql`now()` })
    .where(and(eq(allocations.orgId, orgId), inArray(allocations.id, ids)));
}

export function listAllocationsView(exec: DbExecutor, orgId: string, orderId: string) {
  return exec
    .select({
      id: allocations.id,
      orderLineId: allocations.orderLineId,
      itemId: allocations.itemId,
      sku: items.sku,
      locationId: allocations.locationId,
      locationCode: locations.code,
      qty: allocations.qty,
      status: allocations.status,
      createdAt: allocations.createdAt,
      taskId: sql<string | null>`(select t.id from ${tasks} t
        where t.org_id = ${allocations.orgId} and t.allocation_id = ${allocations.id}
        order by t.id desc limit 1)`,
    })
    .from(allocations)
    .innerJoin(items, eq(items.id, allocations.itemId))
    .innerJoin(locations, eq(locations.id, allocations.locationId))
    .where(and(eq(allocations.orgId, orgId), eq(allocations.orderId, orderId)))
    .orderBy(asc(allocations.id));
}

/**
 * Where an item could be reserved: active STORAGE bins of the warehouse with available > 0.
 * Read WITHOUT locks to find candidates; the service then locks these balances and re-reads
 * `available` before reserving (something may have changed in between).
 *
 * Strategy (ADR-0020): the item's home bin first, then bins in path order (the walking order of
 * the aisles), so pickers visit as few bins as possible and go through the warehouse in one
 * direction. FEFO/FIFO need lots and are deferred; only this ORDER BY would change.
 */
export function allocationCandidates(
  exec: DbExecutor,
  orgId: string,
  warehouseId: string,
  itemIds: string[],
) {
  return exec
    .select({
      locationId: inventoryBalances.locationId,
      itemId: inventoryBalances.itemId,
      code: locations.code,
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
      items,
      and(eq(items.orgId, inventoryBalances.orgId), eq(items.id, inventoryBalances.itemId)),
    )
    .where(
      and(
        eq(inventoryBalances.orgId, orgId),
        inArray(inventoryBalances.itemId, itemIds),
        eq(locations.warehouseId, warehouseId),
        eq(locations.kind, 'BIN'),
        eq(locations.type, 'STORAGE'),
        eq(locations.isActive, true),
        gt(sql`${inventoryBalances.onHand} - ${inventoryBalances.allocated}`, 0),
      ),
    )
    .orderBy(
      asc(inventoryBalances.itemId),
      desc(sql`(${items.homeLocationId} = ${locations.id})`),
      asc(locations.path),
      asc(locations.id),
    );
}

// ------------------------------------------------------------------ staging, shipment

/** The warehouse's staging bin: the first active BIN of type STAGING by code. */
export async function findStagingBin(exec: DbExecutor, orgId: string, warehouseId: string) {
  const [row] = await exec
    .select({ id: locations.id, code: locations.code })
    .from(locations)
    .where(
      and(
        eq(locations.orgId, orgId),
        eq(locations.warehouseId, warehouseId),
        eq(locations.kind, 'BIN'),
        eq(locations.type, 'STAGING'),
        eq(locations.isActive, true),
      ),
    )
    .orderBy(asc(locations.code))
    .limit(1);
  return row;
}

/** Units of the order waiting in staging: finished picks, per staging bin × item. */
export function stagedStock(exec: DbExecutor, orgId: string, orderId: string) {
  return exec
    .select({
      locationId: sql<string>`${tasks.toLocationId}`,
      // PICK tasks always name their item (tasks_item_ck); only COUNT tasks have none.
      itemId: sql<string>`${tasks.itemId}`,
      qty: sql<number>`sum(${tasks.qty})::int`,
    })
    .from(tasks)
    .where(
      and(
        eq(tasks.orgId, orgId),
        eq(tasks.orderId, orderId),
        eq(tasks.type, 'PICK'),
        eq(tasks.status, 'DONE'),
      ),
    )
    .groupBy(tasks.toLocationId, tasks.itemId);
}

export async function orderTaskCounts(exec: DbExecutor, orgId: string, orderId: string) {
  const [row] = await exec
    .select({
      open: sql<number>`count(*) filter (where ${tasks.status} in ('OPEN','IN_PROGRESS'))::int`,
      done: sql<number>`count(*) filter (where ${tasks.status} = 'DONE')::int`,
    })
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), eq(tasks.orderId, orderId)));
  return { open: row?.open ?? 0, done: row?.done ?? 0 };
}

export async function insertShipment(
  exec: DbExecutor,
  values: typeof shipments.$inferInsert,
): Promise<void> {
  await exec.insert(shipments).values(values);
}

export async function findShipmentView(exec: DbExecutor, orgId: string, orderId: string) {
  const [row] = await exec
    .select({
      id: shipments.id,
      carrier: shipments.carrier,
      trackingNo: shipments.trackingNo,
      movementId: shipments.movementId,
      shippedBy: users.displayName,
      shippedAt: shipments.createdAt,
    })
    .from(shipments)
    .leftJoin(users, eq(users.id, shipments.shippedBy))
    .where(and(eq(shipments.orgId, orgId), eq(shipments.orderId, orderId)));
  return row;
}
