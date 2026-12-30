import { and, asc, desc, eq, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbExecutor } from '../../db/client.js';
import {
  asns,
  counts,
  items,
  locations,
  orders,
  tasks,
  users,
  warehouses,
} from '../../db/schema/index.js';

/** SQL for work tasks. Every query filters by org_id (ADR-0006). */

export type TaskRow = typeof tasks.$inferSelect;
export type TaskInsert = typeof tasks.$inferInsert;

export async function insertTasks(exec: DbExecutor, rows: TaskInsert[]): Promise<TaskRow[]> {
  if (rows.length === 0) return [];
  return exec.insert(tasks).values(rows).returning();
}

/**
 * Plain row, optionally FOR UPDATE. Claiming and completing lock the task so two operators
 * pressing "Start" on the same task can't both get it: the second waits, then sees
 * IN_PROGRESS and gets a clear 409.
 */
export async function findTask(
  exec: DbExecutor,
  orgId: string,
  id: string,
  lock = false,
): Promise<TaskRow | undefined> {
  const query = exec
    .select()
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), eq(tasks.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export async function updateTask(
  exec: DbExecutor,
  orgId: string,
  id: string,
  patch: Partial<TaskInsert>,
): Promise<TaskRow> {
  const [row] = await exec
    .update(tasks)
    .set({ ...patch, version: sql`${tasks.version} + 1` })
    .where(and(eq(tasks.orgId, orgId), eq(tasks.id, id)))
    .returning();
  return row!;
}

/**
 * Unfinished tasks of one ASN or one order. Callers hold that header's lock, so between this
 * count and their commit no other task of the same header can finish (exactly one closer).
 */
export async function countUnfinishedTasks(
  exec: DbExecutor,
  orgId: string,
  source: { asnId: string } | { orderId: string } | { countId: string },
): Promise<number> {
  const bySource =
    'asnId' in source
      ? eq(tasks.asnId, source.asnId)
      : 'orderId' in source
        ? eq(tasks.orderId, source.orderId)
        : eq(tasks.countId, source.countId);
  const [row] = await exec
    .select({ n: sql<number>`count(*)::int` })
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), bySource, inArray(tasks.status, ['OPEN', 'IN_PROGRESS'])));
  return row?.n ?? 0;
}

// ------------------------------------------------------------------ read model

const fromLoc = alias(locations, 'from_loc');
const suggestedLoc = alias(locations, 'suggested_loc');
const toLoc = alias(locations, 'to_loc');
const assignee = alias(users, 'assignee');

const viewColumns = {
  id: tasks.id,
  type: tasks.type,
  status: tasks.status,
  warehouseId: tasks.warehouseId,
  warehouseCode: warehouses.code,
  itemId: tasks.itemId,
  sku: items.sku,
  itemName: items.name,
  qty: tasks.qty,
  fromLocationId: tasks.fromLocationId,
  fromCode: fromLoc.code,
  suggestedLocationId: tasks.suggestedLocationId,
  suggestedCode: suggestedLoc.code,
  toLocationId: tasks.toLocationId,
  toCode: toLoc.code,
  overrideReason: tasks.overrideReason,
  note: tasks.note,
  asnId: tasks.asnId,
  asnNumber: asns.asnNumber,
  orderId: tasks.orderId,
  orderNumber: orders.orderNumber,
  allocationId: tasks.allocationId,
  countId: tasks.countId,
  countNumber: counts.countNumber,
  assignedTo: tasks.assignedTo,
  assigneeName: assignee.displayName,
  movementId: tasks.movementId,
  version: tasks.version,
  createdAt: tasks.createdAt,
  updatedAt: tasks.updatedAt,
  completedAt: tasks.completedAt,
};

export interface TaskListFilter {
  type?: TaskRow['type'] | undefined;
  /** Undefined = the work still to do (OPEN + IN_PROGRESS). */
  status?: TaskRow['status'] | undefined;
  asnId?: string | undefined;
  orderId?: string | undefined;
  countId?: string | undefined;
  assignedTo?: string | undefined;
  beforeId?: string | undefined;
  limit: number;
}

function viewQuery(exec: DbExecutor, where: SQL | undefined) {
  return (
    exec
      .select(viewColumns)
      .from(tasks)
      .innerJoin(warehouses, eq(warehouses.id, tasks.warehouseId))
      // LEFT: a COUNT task names no item (the operator finds out what is in the bin).
      .leftJoin(items, eq(items.id, tasks.itemId))
      .innerJoin(fromLoc, eq(fromLoc.id, tasks.fromLocationId))
      .leftJoin(suggestedLoc, eq(suggestedLoc.id, tasks.suggestedLocationId))
      .leftJoin(toLoc, eq(toLoc.id, tasks.toLocationId))
      .leftJoin(asns, eq(asns.id, tasks.asnId))
      .leftJoin(orders, eq(orders.id, tasks.orderId))
      .leftJoin(counts, eq(counts.id, tasks.countId))
      .leftJoin(assignee, eq(assignee.id, tasks.assignedTo))
      .where(where)
  );
}

export function listTasksView(exec: DbExecutor, orgId: string, f: TaskListFilter) {
  return viewQuery(
    exec,
    and(
      eq(tasks.orgId, orgId),
      f.type ? eq(tasks.type, f.type) : undefined,
      f.status ? eq(tasks.status, f.status) : inArray(tasks.status, ['OPEN', 'IN_PROGRESS']),
      f.asnId ? eq(tasks.asnId, f.asnId) : undefined,
      f.orderId ? eq(tasks.orderId, f.orderId) : undefined,
      f.countId ? eq(tasks.countId, f.countId) : undefined,
      f.assignedTo ? eq(tasks.assignedTo, f.assignedTo) : undefined,
      f.beforeId ? lt(tasks.id, f.beforeId) : undefined,
    ),
  )
    .orderBy(desc(tasks.id))
    .limit(f.limit + 1);
}

export async function findTaskView(exec: DbExecutor, orgId: string, id: string) {
  const [row] = await viewQuery(exec, and(eq(tasks.orgId, orgId), eq(tasks.id, id)));
  return row;
}
export type TaskViewRow = NonNullable<Awaited<ReturnType<typeof findTaskView>>>;

// ------------------------------------------------------------------ operator summary (Phase 8)

/**
 * Open / in-progress / mine counts per task type in one pass. `count(*) FILTER (WHERE …)` lets a
 * single GROUP BY produce several counters, instead of one query per number on the screen.
 */
export async function summarizeOpenTasks(
  exec: DbExecutor,
  orgId: string,
  userId: string,
  types: TaskRow['type'][],
) {
  return exec
    .select({
      type: tasks.type,
      open: sql<number>`(count(*) filter (where ${tasks.status} = 'OPEN'))::int`,
      inProgress: sql<number>`(count(*) filter (where ${tasks.status} = 'IN_PROGRESS'))::int`,
      mine: sql<number>`(count(*) filter (where ${tasks.status} = 'IN_PROGRESS' and ${tasks.assignedTo} = ${userId}))::int`,
    })
    .from(tasks)
    .where(
      and(
        eq(tasks.orgId, orgId),
        inArray(tasks.status, ['OPEN', 'IN_PROGRESS']),
        inArray(tasks.type, types),
      ),
    )
    .groupBy(tasks.type);
}

// ------------------------------------------------------------------ work queue (Phase 6)

/** The caller's own task in progress, if any (oldest first): "next" gives that back first. */
export async function findMyTaskInProgress(
  exec: DbExecutor,
  orgId: string,
  userId: string,
  types: TaskRow['type'][],
): Promise<TaskRow | undefined> {
  const [row] = await exec
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.orgId, orgId),
        eq(tasks.assignedTo, userId),
        eq(tasks.status, 'IN_PROGRESS'),
        inArray(tasks.type, types),
      ),
    )
    .orderBy(asc(tasks.id))
    .limit(1);
  return row;
}

/** How many tasks this person has started and not finished (any type). */
export async function countMyTasksInProgress(
  exec: DbExecutor,
  orgId: string,
  userId: string,
): Promise<number> {
  const [row] = await exec
    .select({ n: sql<number>`count(*)::int` })
    .from(tasks)
    .where(
      and(eq(tasks.orgId, orgId), eq(tasks.assignedTo, userId), eq(tasks.status, 'IN_PROGRESS')),
    );
  return Number(row?.n ?? 0);
}

/**
 * The oldest OPEN task of the given types, locked FOR UPDATE SKIP LOCKED.
 *
 * SKIP LOCKED is the work-queue trick: rows another transaction has locked are not waited for,
 * they are simply skipped. Twenty operators pressing "Next task" at the same moment each lock a
 * DIFFERENT row, immediately, instead of nineteen of them queueing behind the first and then
 * finding it taken. (A plain FOR UPDATE would serialize them; no lock at all would hand the
 * same task to several people.)
 */
export async function lockNextOpenTask(
  exec: DbExecutor,
  orgId: string,
  types: TaskRow['type'][],
): Promise<TaskRow | undefined> {
  const [row] = await exec
    .select()
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), eq(tasks.status, 'OPEN'), inArray(tasks.type, types)))
    .orderBy(asc(tasks.id))
    .limit(1)
    .for('update', { skipLocked: true });
  return row;
}
