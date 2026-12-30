import {
  CompleteCountSchema,
  CompletePickSchema,
  CompletePutawaySchema,
  ErrorCode,
  Permission,
  TASK_STATUS_LABELS,
  TASK_TYPE_LABELS,
  type CompleteCount,
  type CompletePick,
  type CompletePutaway,
  type ListResponse,
  type NextTask,
  type NextTaskResponse,
  TASK_TYPES,
  type Task,
  type TaskListQuery,
  type TaskSummary,
  type TaskType,
} from '@wms/shared';
import { withTx, type Db, type DbExecutor, type Tx } from '../../db/client.js';
import { commandTx } from '../../lib/command-tx.js';
import {
  AppError,
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  ValidationError,
} from '../../lib/errors.js';
import { iso, notFound, referenceNotFound, ruleViolation, tenantOf } from '../../lib/guards.js';
import { decodeIdCursor, toIdPage } from '../../lib/keyset.js';
import type { RequestContext } from '../../lib/request-context.js';
import { zodIssuesToFieldErrors } from '../../middleware/validate.js';
import { recordAudit } from '../audit/audit.repository.js';
import {
  countAttempts,
  findCount,
  insertCountLines,
  itemsInBins,
  updateCount,
} from '../counts/count.repository.js';
import { findAsn, findItemsByIds, updateAsn } from '../inbound/inbound.repository.js';
import { lockStock, postMovement } from '../inventory/inventory.posting.js';
import { findLocation } from '../masterdata/locations/location.repository.js';
import { findOrder, setAllocationStatus, updateOrder } from '../outbound/outbound.repository.js';
import {
  countUnfinishedTasks,
  countMyTasksInProgress,
  findMyTaskInProgress,
  findTask,
  findTaskView,
  listTasksView,
  lockNextOpenTask,
  summarizeOpenTasks,
  updateTask,
  type TaskRow,
  type TaskViewRow,
} from './task.repository.js';

/**
 * Work tasks (Phase 5 PUTAWAY, ADR-0019; Phase 6 PICK and the work queue, ADR-0021).
 *
 *   claim     OPEN → IN_PROGRESS, assigned to the caller (a second claimer gets 409)
 *   release   IN_PROGRESS → OPEN (the assignee, or a manager, gives it back)
 *   next      my task in progress, else the oldest OPEN one (FOR UPDATE SKIP LOCKED)
 *   complete  PUTAWAY: MOVE dock → scanned storage bin (reason if not the suggestion);
 *             closes the ASN when it was the last one.
 *             PICK: scanned bin and item must match; PICK movement bin → staging moves the
 *             units AND their reservation; the order becomes PICKED with the last pick.
 *             COUNT (Phase 7, ADR-0022): scanned bin must match; records what was found and
 *             SNAPSHOTS what the system expected (no stock moves); the count goes to REVIEW
 *             with the last bin.
 *
 * Who may work a task depends on its type: putaway is inbound work (inbound:receive), picking
 * is outbound work (outbound:fulfil), counting is counts:perform. Releasing someone else's task
 * needs the manage permission of that side.
 *
 * Lock order on complete: header (ASN, order or count) → task → postMovement / balances, the
 * same order the inbound, outbound and count commands use, so they never deadlock each other.
 */
export interface TaskService {
  list(ctx: RequestContext, query: TaskListQuery): Promise<ListResponse<Task>>;
  get(ctx: RequestContext, id: string): Promise<Task>;
  claim(ctx: RequestContext, id: string): Promise<Task>;
  release(ctx: RequestContext, id: string): Promise<Task>;
  next(ctx: RequestContext, input: NextTask): Promise<NextTaskResponse>;
  summary(ctx: RequestContext): Promise<TaskSummary>;
  complete(ctx: RequestContext, id: string, body: unknown): Promise<Task>;
  completePutaway(ctx: RequestContext, id: string, input: CompletePutaway): Promise<Task>;
  completePick(ctx: RequestContext, id: string, input: CompletePick): Promise<Task>;
  completeCount(ctx: RequestContext, id: string, input: CompleteCount): Promise<Task>;
}

const WORK_PERMISSION: Readonly<Record<TaskType, Permission>> = {
  PUTAWAY: Permission.INBOUND_RECEIVE,
  PICK: Permission.OUTBOUND_FULFIL,
  COUNT: Permission.COUNTS_PERFORM,
};
const MANAGE_PERMISSION: Readonly<Record<TaskType, Permission>> = {
  PUTAWAY: Permission.INBOUND_MANAGE,
  PICK: Permission.OUTBOUND_MANAGE,
  COUNT: Permission.COUNTS_APPROVE,
};

/** Putaway and pick tasks always name item and quantity (tasks_item_ck); counts never do. */
function movingWork(task: TaskRow): { itemId: string; qty: number } {
  if (task.itemId === null || task.qty === null) {
    throw new Error(`task ${task.id} (${task.type}) has no item or quantity`);
  }
  return { itemId: task.itemId, qty: task.qty };
}

const has = (ctx: RequestContext, p: Permission) => ctx.auth?.permissions.includes(p) ?? false;

/** The task types this caller may work on. */
export function workableTypes(ctx: RequestContext): TaskType[] {
  return (Object.keys(WORK_PERMISSION) as TaskType[]).filter((t) => has(ctx, WORK_PERMISSION[t]));
}

function assertMayWork(ctx: RequestContext, task: TaskRow): void {
  if (!has(ctx, WORK_PERMISSION[task.type])) {
    throw new ForbiddenError({
      detail: "You don't have permission to work on this kind of task.",
      context: { type: task.type },
    });
  }
}

export function toTask(row: TaskViewRow): Task {
  const ref = (id: string | null, code: string | null) => (id && code ? { id, code } : null);
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    warehouse: { id: row.warehouseId, code: row.warehouseCode },
    itemId: row.itemId,
    sku: row.sku,
    itemName: row.itemName,
    qty: row.qty,
    fromLocation: { id: row.fromLocationId, code: row.fromCode },
    suggestedLocation: ref(row.suggestedLocationId, row.suggestedCode),
    toLocation: ref(row.toLocationId, row.toCode),
    overrideReason: row.overrideReason,
    note: row.note,
    asn: ref(row.asnId, row.asnNumber),
    order: ref(row.orderId, row.orderNumber),
    count: ref(row.countId, row.countNumber),
    assignedTo:
      row.assignedTo && row.assigneeName ? { id: row.assignedTo, name: row.assigneeName } : null,
    movementId: row.movementId,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    completedAt: row.completedAt ? iso(row.completedAt) : null,
  };
}

async function loadTask(exec: DbExecutor, orgId: string, id: string): Promise<Task> {
  const row = await findTaskView(exec, orgId, id);
  if (!row) throw notFound('Task');
  return toTask(row);
}

/** Tasks one person may have started at once via "Start" (claim). */
export const MAX_TASKS_IN_PROGRESS = 5;

function invalidState(task: TaskRow, action: string): BusinessRuleError {
  return new BusinessRuleError(ErrorCode.TASK_INVALID_STATE, {
    detail: `This task is ${TASK_STATUS_LABELS[task.status]}; it can't be ${action}.`,
    context: { status: task.status },
  });
}

function takenByOther(): ConflictError {
  return new ConflictError(ErrorCode.TASK_NOT_ASSIGNED, {
    detail: 'Someone else is already doing this task. Pick another one.',
  });
}

/** Shared checks before completing: right type, workable, not someone else's, not finished. */
function assertCompletable(ctx: RequestContext, task: TaskRow, type: TaskType): void {
  const { userId } = tenantOf(ctx);
  if (task.type !== type) {
    throw invalidState(task, `completed as a ${TASK_TYPE_LABELS[type].toLowerCase()}`);
  }
  assertMayWork(ctx, task);
  if (task.status === 'IN_PROGRESS' && task.assignedTo !== userId) throw takenByOther();
  // Completing an OPEN task claims it on the way (scan-and-go on the floor).
  if (task.status !== 'OPEN' && task.status !== 'IN_PROGRESS')
    throw invalidState(task, 'completed');
}

/**
 * Lock order: the header first. The task is read unlocked only to learn which header it
 * belongs to, then the header is locked, then the task.
 */
async function lockForCompletion(tx: Tx, orgId: string, id: string) {
  const peek = await findTask(tx, orgId, id);
  if (!peek) throw notFound('Task');
  const asn = peek.asnId ? await findAsn(tx, orgId, peek.asnId, true) : undefined;
  const order = peek.orderId ? await findOrder(tx, orgId, peek.orderId, true) : undefined;
  const count = peek.countId ? await findCount(tx, orgId, peek.countId, true) : undefined;
  const task = (await findTask(tx, orgId, id, true))!;
  return { asn, order, count, task };
}

export function createTaskService(db: Db): TaskService {
  const service: TaskService = {
    async list(ctx, query) {
      const { orgId, userId } = tenantOf(ctx);
      const rows = await listTasksView(db, orgId, {
        type: query.type,
        status: query.status,
        asnId: query.asnId,
        orderId: query.orderId,
        countId: query.countId,
        assignedTo: query.mine ? userId : undefined,
        beforeId: decodeIdCursor(query.cursor),
        limit: query.limit,
      });
      return toIdPage(rows.map(toTask), query.limit);
    },

    async get(ctx, id) {
      return loadTask(db, tenantOf(ctx).orgId, id);
    },

    async claim(ctx, id) {
      const { orgId, userId } = tenantOf(ctx);
      return withTx(db, async (tx) => {
        const task = await findTask(tx, orgId, id, true);
        if (!task) throw notFound('Task');
        assertMayWork(ctx, task);
        if (task.status === 'IN_PROGRESS') {
          // Pressing "Start" twice is harmless; someone else's task is not yours.
          if (task.assignedTo === userId) return loadTask(tx, orgId, id);
          throw takenByOther();
        }
        if (task.status !== 'OPEN') throw invalidState(task, 'started');
        // No hoarding (Phase 10 security review, L3): one person can't claim every task and
        // leave the rest of the shift with nothing. "Next task" already gives one at a time.
        if ((await countMyTasksInProgress(tx, orgId, userId)) >= MAX_TASKS_IN_PROGRESS) {
          throw new BusinessRuleError(ErrorCode.TASK_INVALID_STATE, {
            detail: `You already have ${MAX_TASKS_IN_PROGRESS} tasks in progress. Finish or release one first.`,
          });
        }
        await updateTask(tx, orgId, id, { status: 'IN_PROGRESS', assignedTo: userId });
        return loadTask(tx, orgId, id);
      });
    },

    async release(ctx, id) {
      const { orgId, userId } = tenantOf(ctx);
      return withTx(db, async (tx) => {
        const task = await findTask(tx, orgId, id, true);
        if (!task) throw notFound('Task');
        assertMayWork(ctx, task);
        if (task.status !== 'IN_PROGRESS') throw invalidState(task, 'released');
        if (task.assignedTo !== userId && !has(ctx, MANAGE_PERMISSION[task.type])) {
          throw takenByOther();
        }
        await updateTask(tx, orgId, id, { status: 'OPEN', assignedTo: null });
        return loadTask(tx, orgId, id);
      });
    },

    async next(ctx, input) {
      const { orgId, userId } = tenantOf(ctx);
      const types = workableTypes(ctx).filter((t) => !input.type || t === input.type);
      if (types.length === 0) return { task: null };
      return withTx(db, async (tx) => {
        const mine = await findMyTaskInProgress(tx, orgId, userId, types);
        if (mine) return { task: await loadTask(tx, orgId, mine.id) };
        const open = await lockNextOpenTask(tx, orgId, types);
        if (!open) return { task: null };
        await updateTask(tx, orgId, open.id, { status: 'IN_PROGRESS', assignedTo: userId });
        ctx.log.info({ taskId: open.id, type: open.type }, 'next task claimed');
        return { task: await loadTask(tx, orgId, open.id) };
      });
    },

    /**
     * The operator home screen (Phase 8). Read-only and unlocked: the numbers are a hint for
     * the person, and "Next task" (SKIP LOCKED) decides who actually gets which task.
     */
    async summary(ctx) {
      const { orgId, userId } = tenantOf(ctx);
      const types = workableTypes(ctx);
      if (types.length === 0) return { types: [], myTask: null };
      const rows = await summarizeOpenTasks(db, orgId, userId, types);
      const byType = new Map(rows.map((r) => [r.type, r]));
      const mine = await findMyTaskInProgress(db, orgId, userId, types);
      return {
        types: TASK_TYPES.filter((t) => types.includes(t)).map((type) => {
          const row = byType.get(type);
          return {
            type,
            open: row?.open ?? 0,
            inProgress: row?.inProgress ?? 0,
            mine: row?.mine ?? 0,
          };
        }),
        myTask: mine ? await loadTask(db, orgId, mine.id) : null,
      };
    },

    /**
     * POST /tasks/:id/complete: the body's shape depends on the task's type, so the route
     * passes the raw body and this method validates it with the right schema.
     */
    async complete(ctx, id, body) {
      const { orgId } = tenantOf(ctx);
      const task = await findTask(db, orgId, id);
      if (!task) throw notFound('Task');
      const schema =
        task.type === 'PICK'
          ? CompletePickSchema
          : task.type === 'COUNT'
            ? CompleteCountSchema
            : CompletePutawaySchema;
      const parsed = schema.safeParse(body ?? {});
      if (!parsed.success) {
        throw new ValidationError(
          zodIssuesToFieldErrors(parsed.error.issues).map((e) => ({
            path: `body.${e.path}`,
            message: e.message,
          })),
        );
      }
      if (task.type === 'PICK') return service.completePick(ctx, id, parsed.data as CompletePick);
      if (task.type === 'COUNT') {
        return service.completeCount(ctx, id, parsed.data as CompleteCount);
      }
      return service.completePutaway(ctx, id, parsed.data as CompletePutaway);
    },

    async completePutaway(ctx, id, input) {
      const { orgId, userId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const { asn, task } = await lockForCompletion(tx, orgId, id);
        assertCompletable(ctx, task, 'PUTAWAY');

        const path = 'body.toLocationId';
        const to = await findLocation(tx, orgId, input.toLocationId);
        if (!to || to.warehouseId !== task.warehouseId) {
          throw referenceNotFound(path, 'Bin not found in this warehouse.');
        }
        if (!to.isActive) {
          throw ruleViolation(ErrorCode.BUSINESS_RULE_VIOLATION, path, `${to.code} is inactive.`);
        }
        if (to.kind !== 'BIN' || to.type !== 'STORAGE') {
          throw ruleViolation(
            ErrorCode.INVALID_LOCATION_TYPE,
            path,
            `${to.code} is a ${to.type} ${to.kind.toLowerCase()}; put away into a STORAGE bin.`,
          );
        }

        // A different bin than suggested needs a reason (managers review these).
        const overridden = task.suggestedLocationId !== null && to.id !== task.suggestedLocationId;
        if (overridden && !input.overrideReason) {
          const suggested = await findLocation(tx, orgId, task.suggestedLocationId!);
          const message = `${to.code} isn't the suggested bin ${suggested?.code ?? ''}. Choose a reason.`;
          throw new AppError(400, ErrorCode.OVERRIDE_REASON_REQUIRED, 'Override reason required', {
            detail: message,
            errors: [{ path: 'body.overrideReason', message }],
          });
        }

        const { itemId, qty } = movingWork(task);
        const posted = await postMovement(tx, ctx, {
          type: 'MOVE',
          reference: asn?.asnNumber ?? null,
          note: input.note,
          lines: [
            { locationId: task.fromLocationId, itemId, qtyDelta: -qty },
            {
              locationId: to.id,
              itemId,
              qtyDelta: qty,
              fields: { location: path },
            },
          ],
        });
        await updateTask(tx, orgId, id, {
          status: 'DONE',
          assignedTo: userId,
          toLocationId: to.id,
          overrideReason: overridden ? input.overrideReason : null,
          note: input.note,
          movementId: posted.movementId,
          completedAt: new Date(),
        });
        if (overridden) {
          await recordAudit(tx, ctx, {
            action: 'task.putaway.overridden',
            orgId,
            actorUserId: userId,
            entityType: 'task',
            entityId: id,
            details: { to: to.code, reason: input.overrideReason, note: input.note },
          });
        }

        // Last putaway of the ASN → CLOSED, in this same transaction. Every completer holds
        // the ASN lock while counting, so exactly one of two parallel "last" tasks closes it.
        if (
          asn &&
          asn.status === 'RECEIVED' &&
          (await countUnfinishedTasks(tx, orgId, { asnId: asn.id })) === 0
        ) {
          const closed = await updateAsn(tx, orgId, asn.id, {
            status: 'CLOSED',
            closedAt: new Date(),
          });
          await recordAudit(tx, ctx, {
            action: 'inbound.asn.closed',
            orgId,
            actorUserId: userId,
            entityType: 'asn',
            entityId: asn.id,
            details: { asnNumber: closed.asnNumber, reason: 'all putaway done' },
          });
          ctx.log.info({ asnId: asn.id }, 'ASN closed');
        }
        ctx.log.info({ taskId: id, movementId: posted.movementId, overridden }, 'putaway done');
        return loadTask(tx, orgId, id);
      });
    },

    async completePick(ctx, id, input) {
      const { orgId, userId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const { order, task } = await lockForCompletion(tx, orgId, id);
        assertCompletable(ctx, task, 'PICK');

        // Scan checks: the right bin and the right item, or nothing happens.
        if (input.scannedLocationId !== task.fromLocationId) {
          const scanned = await findLocation(tx, orgId, input.scannedLocationId);
          const expected = await findLocation(tx, orgId, task.fromLocationId);
          throw ruleViolation(
            ErrorCode.WRONG_LOCATION,
            'body.scannedLocationId',
            `You scanned ${scanned?.code ?? 'an unknown bin'}; this pick is from ${expected?.code ?? 'another bin'}.`,
          );
        }
        if (input.scannedItemId !== task.itemId) {
          throw ruleViolation(
            ErrorCode.WRONG_ITEM,
            'body.scannedItemId',
            'That is not the item this task asks for. Check the label and scan again.',
          );
        }
        const staging = task.suggestedLocationId!; // set at release: the warehouse's STAGING bin
        const { itemId, qty } = movingWork(task);

        // PICK: the units and their reservation move together, bin → staging.
        const posted = await postMovement(tx, ctx, {
          type: 'PICK',
          reference: order?.orderNumber ?? null,
          lines: [
            {
              locationId: task.fromLocationId,
              itemId,
              qtyDelta: -qty,
              allocatedDelta: -qty,
            },
            {
              locationId: staging,
              itemId,
              qtyDelta: qty,
              allocatedDelta: qty,
            },
          ],
        });
        await updateTask(tx, orgId, id, {
          status: 'DONE',
          assignedTo: userId,
          toLocationId: staging,
          movementId: posted.movementId,
          completedAt: new Date(),
        });
        if (task.allocationId) {
          await setAllocationStatus(tx, orgId, [task.allocationId], 'PICKED');
        }

        // Last pick of the order → PICKED (same "count under the header lock" rule as ASNs).
        if (
          order &&
          order.status === 'PICKING' &&
          (await countUnfinishedTasks(tx, orgId, { orderId: order.id })) === 0
        ) {
          const picked = await updateOrder(tx, orgId, order.id, {
            status: 'PICKED',
            pickedAt: new Date(),
          });
          await recordAudit(tx, ctx, {
            action: 'outbound.order.picked',
            orgId,
            actorUserId: userId,
            entityType: 'order',
            entityId: order.id,
            details: { orderNumber: picked.orderNumber },
          });
          ctx.log.info({ orderId: order.id }, 'order picked');
        }
        ctx.log.info({ taskId: id, movementId: posted.movementId }, 'pick done');
        return loadTask(tx, orgId, id);
      });
    },

    /**
     * A blind count of one bin. Nothing moves: the result is recorded as count_lines, each with
     * the SNAPSHOT of what the system expected at this moment. The snapshot is read with the
     * bin's balance rows locked FOR UPDATE, so no movement can change them between "read
     * expected" and "commit": expected and counted describe the same instant.
     */
    async completeCount(ctx, id, input) {
      const { orgId, userId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const { count, task } = await lockForCompletion(tx, orgId, id);
        assertCompletable(ctx, task, 'COUNT');
        if (!count || count.status !== 'COUNTING') throw invalidState(task, 'completed');

        const bin = await findLocation(tx, orgId, task.fromLocationId);
        if (input.scannedLocationId !== task.fromLocationId) {
          const scanned = await findLocation(tx, orgId, input.scannedLocationId);
          throw ruleViolation(
            ErrorCode.WRONG_LOCATION,
            'body.scannedLocationId',
            `You scanned ${scanned?.code ?? 'an unknown bin'}; this count is for ${bin?.code ?? 'another bin'}.`,
          );
        }

        // Every scanned item must exist in this organization and be active.
        const known = new Map(
          (
            await findItemsByIds(
              tx,
              orgId,
              input.lines.map((l) => l.itemId),
            )
          ).map((i) => [i.id, i]),
        );
        input.lines.forEach((line, i) => {
          const item = known.get(line.itemId);
          const path = `body.lines.${i}.itemId`;
          if (!item) throw referenceNotFound(path, 'Item not found.');
          if (!item.isActive) {
            throw ruleViolation(
              ErrorCode.BUSINESS_RULE_VIOLATION,
              path,
              `${item.sku} is inactive. Put it aside and tell a manager.`,
            );
          }
        });

        // Snapshot: lock the balances of everything in the bin plus everything scanned.
        const present = await itemsInBins(tx, orgId, [task.fromLocationId]);
        const scanned = new Map(input.lines.map((l) => [l.itemId, l.countedQty]));
        const keys = [
          ...present,
          ...input.lines.map((l) => ({ locationId: task.fromLocationId, itemId: l.itemId })),
        ];
        const balances = await lockStock(tx, ctx, keys);

        const attempt = await countAttempts(tx, orgId, count.id, task.fromLocationId);
        const now = new Date();
        const lines = [...balances.values()]
          // Expected but not found → counted 0; found but not expected → expected 0.
          .filter((b) => b.onHand > 0 || scanned.has(b.itemId))
          .map((b) => ({
            orgId,
            countId: count.id,
            taskId: id,
            attempt,
            warehouseId: task.warehouseId,
            locationId: task.fromLocationId,
            itemId: b.itemId,
            expectedQty: b.onHand,
            countedQty: scanned.get(b.itemId) ?? 0,
            countedBy: userId,
            countedAt: now,
          }));
        await insertCountLines(tx, lines);
        await updateTask(tx, orgId, id, {
          status: 'DONE',
          assignedTo: userId,
          completedAt: now,
        });
        await recordAudit(tx, ctx, {
          action: 'counts.count.counted',
          orgId,
          actorUserId: userId,
          entityType: 'count',
          entityId: count.id,
          details: {
            countNumber: count.countNumber,
            bin: bin?.code,
            attempt,
            items: lines.length,
            withVariance: lines.filter((l) => l.countedQty !== l.expectedQty).length,
          },
        });

        // Last bin → REVIEW, under the count lock (exactly one of two parallel "last" bins).
        if ((await countUnfinishedTasks(tx, orgId, { countId: count.id })) === 0) {
          const review = await updateCount(tx, orgId, count.id, {
            status: 'REVIEW',
            reviewAt: now,
          });
          await recordAudit(tx, ctx, {
            action: 'counts.count.review',
            orgId,
            actorUserId: userId,
            entityType: 'count',
            entityId: count.id,
            details: { countNumber: review.countNumber },
          });
          ctx.log.info({ countId: count.id }, 'count ready for review');
        }
        ctx.log.info(
          { taskId: id, countId: count.id, lines: lines.length, attempt },
          'bin counted',
        );
        return loadTask(tx, orgId, id);
      });
    },
  };
  return service;
}
