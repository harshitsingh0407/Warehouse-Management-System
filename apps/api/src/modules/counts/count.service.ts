import {
  canCountTransition,
  COUNT_STATUS_LABELS,
  ErrorCode,
  Permission,
  recountSuggested,
  type Count,
  type CountBin,
  type CountListQuery,
  type CountStatus,
  type CountSummary,
  type CreateCount,
  type ListResponse,
  type Recount,
} from '@wms/shared';
import { withTx, type Db, type DbExecutor, type Tx } from '../../db/client.js';
import { commandTx } from '../../lib/command-tx.js';
import { AppError, BusinessRuleError } from '../../lib/errors.js';
import {
  assertVersion,
  iso,
  notFound,
  referenceNotFound,
  ruleViolation,
  tenantOf,
} from '../../lib/guards.js';
import { decodeIdCursor, toIdPage } from '../../lib/keyset.js';
import type { RequestContext } from '../../lib/request-context.js';
import { formatDocumentNumber, nextSequenceValue } from '../../lib/sequences.js';
import { recordAudit } from '../audit/audit.repository.js';
import { balanceKey, lockStock, postMovement } from '../inventory/inventory.posting.js';
import { lockLocationsForPosting } from '../inventory/inventory.repository.js';
import { findLocation } from '../masterdata/locations/location.repository.js';
import { findWarehouse } from '../masterdata/warehouses/warehouse.repository.js';
import { insertTasks } from '../tasks/task.repository.js';
import {
  binsInOpenCounts,
  cancelOpenCountTasks,
  findCount,
  findCountView,
  insertCount,
  itemsInBins,
  listCounts,
  listCountLinesView,
  listCountTasks,
  listOpenCountLines,
  lockCountCreation,
  ordersReserving,
  setCountLineStatus,
  updateCount,
  type CountRow,
  type CountSummaryRow,
  type CountTaskRow,
} from './count.repository.js';

/**
 * Cycle counts (Phase 7, ADR-0022).
 *
 *   create    validate bins, CC-number from org_sequences, one COUNT task per bin  → COUNTING
 *   (task)    operators count blind; the last bin moves the count to REVIEW (task.service)
 *   recount   chosen bins get a new blind task; their lines become SUPERSEDED     → COUNTING
 *   approve   stale check, separation of duties, one ADJUSTMENT per bin with a variance
 *             (reason COUNT_VARIANCE, reference = count number)                    → CLOSED
 *   cancel    open tasks cancelled; nothing was posted, so nothing to undo          → CANCELLED
 *
 * Every command locks the count row first (count → task → bins → balances), checks the status
 * against @wms/shared COUNT_TRANSITIONS, and writes an audit row, in one transaction.
 */
export interface CountService {
  list(ctx: RequestContext, query: CountListQuery): Promise<ListResponse<CountSummary>>;
  get(ctx: RequestContext, id: string): Promise<Count>;
  create(ctx: RequestContext, input: CreateCount): Promise<Count>;
  recount(ctx: RequestContext, id: string, input: Recount): Promise<Count>;
  approve(ctx: RequestContext, id: string, version: number): Promise<Count>;
  cancel(ctx: RequestContext, id: string, version: number): Promise<Count>;
}

/** Bins that may be counted: where stock is kept and can be wrong. */
const COUNTABLE_TYPES: readonly string[] = ['STORAGE', 'QUARANTINE'];

const canSeeExpected = (ctx: RequestContext) =>
  ctx.auth?.permissions.includes(Permission.COUNTS_APPROVE) ?? false;

// ------------------------------------------------------------------ mapping

function toSummary(row: CountSummaryRow): CountSummary {
  return {
    id: row.id,
    countNumber: row.countNumber,
    status: row.status,
    warehouse: { id: row.warehouseId, code: row.warehouseCode },
    binCount: row.binCount,
    countedBins: row.countedBins,
    createdBy: row.createdBy,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** The latest task of every bin (a recount adds a newer one), with its attempt number. */
function latestTasks(tasks: CountTaskRow[]): Map<string, { task: CountTaskRow; attempt: number }> {
  const latest = new Map<string, { task: CountTaskRow; attempt: number }>();
  for (const task of tasks) {
    // `tasks` is in id order, so later rows are later attempts.
    const attempt = (latest.get(task.locationId)?.attempt ?? 0) + 1;
    latest.set(task.locationId, { task, attempt });
  }
  return latest;
}

/**
 * Read-back of one count. Lines carry expected / variance only for `counts:approve`: an operator
 * (or viewer) opening the count page still can't see what the system expected (blind count).
 */
async function loadCount(
  exec: DbExecutor,
  ctx: RequestContext,
  orgId: string,
  id: string,
): Promise<Count> {
  const head = await findCountView(exec, orgId, id);
  if (!head) throw notFound('Count');
  const tasks = await listCountTasks(exec, orgId, id);
  const lines = await listCountLinesView(exec, orgId, id);
  const visible = canSeeExpected(ctx);
  const at = (d: Date | null) => (d ? iso(d) : null);

  const bins: CountBin[] = [...latestTasks(tasks).values()].map(({ task, attempt }) => {
    const binLines = lines.filter((l) => l.locationId === task.locationId);
    let status: CountBin['status'];
    if (task.status === 'OPEN' || task.status === 'IN_PROGRESS') status = 'PENDING';
    else if (task.status === 'CANCELLED') status = 'CANCELLED';
    else if (head.status === 'CLOSED') status = 'APPROVED';
    else status = 'COUNTED';
    const done = task.status === 'DONE';
    return {
      location: { id: task.locationId, code: task.code },
      status,
      attempt,
      taskId: task.id,
      countedBy:
        done && task.assignedTo && task.assigneeName
          ? { id: task.assignedTo, name: task.assigneeName }
          : null,
      countedAt: done ? at(task.completedAt) : null,
      lines: binLines.map((l) => ({
        id: l.id,
        attempt: l.attempt,
        itemId: l.itemId,
        sku: l.sku,
        itemName: l.itemName,
        countedQty: l.countedQty,
        expectedQty: visible ? l.expectedQty : null,
        variance: visible ? l.countedQty - l.expectedQty : null,
        recountSuggested: visible ? recountSuggested(l.expectedQty, l.countedQty) : null,
        status: l.status,
        movementId: l.movementId,
      })),
    };
  });
  bins.sort((a, b) => a.location.code.localeCompare(b.location.code, 'en'));

  return {
    ...toSummary(head),
    notes: head.notes,
    reviewAt: at(head.reviewAt),
    closedAt: at(head.closedAt),
    cancelledAt: at(head.cancelledAt),
    approvedBy: head.approvedBy,
    expectedVisible: visible,
    bins,
  };
}

// ------------------------------------------------------------------ rules

function assertTransition(count: CountRow, to: CountStatus, action: string): void {
  if (canCountTransition(count.status, to)) return;
  const allowed = (Object.keys(COUNT_STATUS_LABELS) as CountStatus[])
    .filter((s) => canCountTransition(s, to))
    .map((s) => COUNT_STATUS_LABELS[s])
    .join(' or ');
  throw new BusinessRuleError(ErrorCode.COUNT_INVALID_STATE, {
    detail: `${count.countNumber} is ${COUNT_STATUS_LABELS[count.status]}; ${action} is only possible while it is ${allowed}.`,
    context: { status: count.status, action },
  });
}

/**
 * Check every chosen bin: in this tenant and warehouse, an active STORAGE or QUARANTINE bin,
 * and not already in another open count. Returns the codes for audit / logs.
 */
async function requireCountableBins(
  tx: Tx,
  orgId: string,
  warehouseId: string,
  locationIds: string[],
): Promise<Map<string, string>> {
  const codes = new Map<string, string>();
  for (const [i, id] of locationIds.entries()) {
    const path = `body.locationIds.${i}`;
    const bin = await findLocation(tx, orgId, id);
    if (!bin || bin.warehouseId !== warehouseId) {
      throw referenceNotFound(path, 'Bin not found in this warehouse.');
    }
    if (bin.kind !== 'BIN' || !COUNTABLE_TYPES.includes(bin.type)) {
      throw ruleViolation(
        ErrorCode.INVALID_LOCATION_TYPE,
        path,
        `${bin.code} is a ${bin.type} ${bin.kind.toLowerCase()}; only STORAGE and QUARANTINE bins are counted.`,
      );
    }
    if (!bin.isActive) {
      throw ruleViolation(ErrorCode.BUSINESS_RULE_VIOLATION, path, `${bin.code} is inactive.`);
    }
    codes.set(id, bin.code);
  }
  const busy = await binsInOpenCounts(tx, orgId, locationIds);
  if (busy.length > 0) {
    const first = busy[0]!;
    const message =
      busy.length === 1
        ? `${first.code} is already being counted in ${first.countNumber}. Finish or cancel that count first.`
        : `${busy.map((b) => b.code).join(', ')} are already in an open count. Finish or cancel it first.`;
    throw new BusinessRuleError(ErrorCode.BIN_ALREADY_IN_COUNT, {
      detail: message,
      errors: busy.map((b) => ({
        path: `body.locationIds.${locationIds.indexOf(b.locationId)}`,
        message: `${b.code} is in ${b.countNumber}.`,
      })),
      context: { bins: busy.map((b) => ({ code: b.code, countNumber: b.countNumber })) },
    });
  }
  return codes;
}

export function createCountService(db: Db): CountService {
  async function audit(
    exec: DbExecutor,
    ctx: RequestContext,
    action: string,
    count: CountRow,
    details: Record<string, unknown> = {},
  ): Promise<void> {
    const { orgId, userId } = tenantOf(ctx);
    await recordAudit(exec, ctx, {
      action: `counts.count.${action}`,
      orgId,
      actorUserId: userId,
      entityType: 'count',
      entityId: count.id,
      details: { countNumber: count.countNumber, ...details },
    });
  }

  async function lockCount(exec: DbExecutor, orgId: string, id: string): Promise<CountRow> {
    const count = await findCount(exec, orgId, id, true);
    if (!count) throw notFound('Count');
    return count;
  }

  return {
    async list(ctx, query) {
      const { orgId } = tenantOf(ctx);
      const rows = await listCounts(db, orgId, {
        q: query.q,
        status: query.status,
        warehouseId: query.warehouseId,
        beforeId: decodeIdCursor(query.cursor),
        limit: query.limit,
      });
      return toIdPage(rows.map(toSummary), query.limit);
    },

    async get(ctx, id) {
      return loadCount(db, ctx, tenantOf(ctx).orgId, id);
    },

    async create(ctx, input) {
      const { orgId, userId } = tenantOf(ctx);
      return withTx(db, async (tx) => {
        const warehouse = await findWarehouse(tx, orgId, input.warehouseId);
        if (!warehouse) throw referenceNotFound('body.warehouseId', 'Warehouse not found.');
        if (!warehouse.isActive) {
          throw ruleViolation(
            ErrorCode.BUSINESS_RULE_VIOLATION,
            'body.warehouseId',
            `${warehouse.code} is inactive.`,
          );
        }
        // Wait for any other count being created in this organization (see lockCountCreation),
        // so the "already in an open count" check below can't race.
        await lockCountCreation(tx, orgId);
        const codes = await requireCountableBins(tx, orgId, warehouse.id, input.locationIds);

        const countNumber = formatDocumentNumber('CC', await nextSequenceValue(tx, orgId, 'count'));
        const count = await insertCount(tx, {
          orgId,
          countNumber,
          warehouseId: warehouse.id,
          notes: input.notes,
          createdBy: userId,
        });
        // One blind task per bin: it names the bin and nothing else.
        await insertTasks(
          tx,
          input.locationIds.map((locationId) => ({
            orgId,
            type: 'COUNT' as const,
            warehouseId: warehouse.id,
            fromLocationId: locationId,
            countId: count.id,
          })),
        );
        await audit(tx, ctx, 'created', count, { bins: [...codes.values()] });
        ctx.log.info({ countId: count.id, countNumber, bins: codes.size }, 'count created');
        return loadCount(tx, ctx, orgId, count.id);
      });
    },

    async recount(ctx, id, input) {
      const { orgId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const count = await lockCount(tx, orgId, id);
        assertVersion('Count', count.version, input.version);
        assertTransition(count, 'COUNTING', 'a recount');

        const latest = latestTasks(await listCountTasks(tx, orgId, id));
        const codes: string[] = [];
        input.locationIds.forEach((locationId, i) => {
          const bin = latest.get(locationId);
          if (!bin || bin.task.status !== 'DONE') {
            throw referenceNotFound(`body.locationIds.${i}`, 'This bin is not part of the count.');
          }
          codes.push(bin.task.code);
        });

        // The earlier attempt stays as history; the new blind task replaces it for review.
        const old = await listOpenCountLines(tx, orgId, id, input.locationIds);
        await setCountLineStatus(
          tx,
          orgId,
          old.map((l) => l.id),
          { status: 'SUPERSEDED' },
        );
        await insertTasks(
          tx,
          input.locationIds.map((locationId) => ({
            orgId,
            type: 'COUNT' as const,
            warehouseId: count.warehouseId,
            fromLocationId: locationId,
            countId: id,
          })),
        );
        const updated = await updateCount(tx, orgId, id, { status: 'COUNTING', reviewAt: null });
        await audit(tx, ctx, 'recounted', updated, { bins: codes });
        ctx.log.info({ countId: id, bins: codes.length }, 'recount ordered');
        return loadCount(tx, ctx, orgId, id);
      });
    },

    async approve(ctx, id, version) {
      const { orgId, userId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const count = await lockCount(tx, orgId, id);
        assertVersion('Count', count.version, version);
        assertTransition(count, 'CLOSED', 'approving');

        const latest = [...latestTasks(await listCountTasks(tx, orgId, id)).values()]
          .map((b) => b.task)
          .filter((t) => t.status === 'DONE');

        // Separation of duties: whoever counted a bin may not approve its result.
        const own = latest.filter((t) => t.assignedTo === userId);
        if (own.length > 0) {
          throw new AppError(403, ErrorCode.SELF_APPROVAL, 'Forbidden', {
            detail: `You counted ${own.map((t) => t.code).join(', ')}, so another manager must approve this count.`,
            context: { bins: own.map((t) => t.code) },
          });
        }

        const lines = await listOpenCountLines(tx, orgId, id);
        const binIds = latest.map((t) => t.locationId);
        const codeOf = new Map(latest.map((t) => [t.locationId, t.code]));

        // Lock in the posting order: bins FOR SHARE, then their balances FOR UPDATE. Which
        // balances: everything counted plus anything with stock in the bins now.
        await lockLocationsForPosting(tx, orgId, [...binIds].sort());
        const present = binIds.length > 0 ? await itemsInBins(tx, orgId, binIds) : [];
        const balances = await lockStock(tx, ctx, [...lines, ...present]);

        // Stale check: the snapshot must still describe the bin. Compare ON HAND (a reservation
        // made since the count changes nothing physical), and look for items that arrived.
        const stale = new Set<string>();
        const counted = new Set(lines.map(balanceKey));
        for (const line of lines) {
          if ((balances.get(balanceKey(line))?.onHand ?? 0) !== line.expectedQty) {
            stale.add(line.locationId);
          }
        }
        for (const b of balances.values()) {
          if (b.onHand > 0 && !counted.has(balanceKey(b))) stale.add(b.locationId);
        }
        if (stale.size > 0) {
          const binCodes = [...stale].map((l) => codeOf.get(l) ?? l).sort();
          throw new BusinessRuleError(ErrorCode.COUNT_STALE, {
            detail: `Stock in ${binCodes.join(', ')} changed after it was counted, so the count no longer matches. Recount ${binCodes.length === 1 ? 'that bin' : 'those bins'}, then approve.`,
            context: { bins: binCodes },
          });
        }

        // A count below what is reserved for orders can't be posted: say which orders.
        for (const line of lines) {
          const allocated = balances.get(balanceKey(line))?.allocated ?? 0;
          if (line.countedQty < allocated) {
            const orderNumbers = (
              await ordersReserving(tx, orgId, line.locationId, line.itemId)
            ).map((o) => o.orderNumber);
            throw new BusinessRuleError(ErrorCode.INSUFFICIENT_STOCK, {
              detail: `${codeOf.get(line.locationId)}: ${line.countedQty} counted, but ${allocated} are reserved for ${orderNumbers.join(', ') || 'orders'}. Reallocate or cancel ${orderNumbers.length === 1 ? 'that order' : 'those orders'} first, or recount.`,
              context: { locationId: line.locationId, itemId: line.itemId, orderNumbers },
            });
          }
        }

        // One ADJUSTMENT per bin that has a variance; lines without one just become APPROVED.
        const now = new Date();
        let adjustedBins = 0;
        let netUnits = 0;
        for (const locationId of binIds) {
          const binLines = lines.filter((l) => l.locationId === locationId);
          const variances = binLines.filter((l) => l.countedQty !== l.expectedQty);
          let movementId: string | null = null;
          if (variances.length > 0) {
            const posted = await postMovement(tx, ctx, {
              type: 'ADJUSTMENT',
              reason: 'COUNT_VARIANCE',
              reference: count.countNumber,
              note: `Cycle count ${count.countNumber}`,
              lines: variances.map((l) => ({
                locationId,
                itemId: l.itemId,
                qtyDelta: l.countedQty - l.expectedQty,
              })),
            });
            movementId = posted.movementId;
            adjustedBins += 1;
            netUnits += variances.reduce((n, l) => n + l.countedQty - l.expectedQty, 0);
          }
          await setCountLineStatus(
            tx,
            orgId,
            binLines.map((l) => l.id),
            { status: 'APPROVED', approvedBy: userId, approvedAt: now, movementId },
          );
        }

        const updated = await updateCount(tx, orgId, id, {
          status: 'CLOSED',
          closedAt: now,
          approvedBy: userId,
        });
        await audit(tx, ctx, 'approved', updated, { bins: binIds.length, adjustedBins, netUnits });
        ctx.log.info({ countId: id, adjustedBins, netUnits }, 'count approved');
        return loadCount(tx, ctx, orgId, id);
      });
    },

    async cancel(ctx, id, version) {
      const { orgId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const count = await lockCount(tx, orgId, id);
        assertVersion('Count', count.version, version);
        assertTransition(count, 'CANCELLED', 'cancelling');
        // Counting posts nothing, so cancelling only stops the remaining work.
        const cancelledTasks = await cancelOpenCountTasks(tx, orgId, id);
        const updated = await updateCount(tx, orgId, id, {
          status: 'CANCELLED',
          cancelledAt: new Date(),
        });
        await audit(tx, ctx, 'cancelled', updated, { cancelledTasks });
        return loadCount(tx, ctx, orgId, id);
      });
    },
  };
}
