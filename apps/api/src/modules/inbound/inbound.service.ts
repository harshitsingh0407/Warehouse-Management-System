import {
  ASN_RECEIVABLE,
  ASN_STATUS_LABELS,
  canAsnTransition,
  discrepancyFlags,
  ErrorCode,
  Permission,
  type Asn,
  type AsnListQuery,
  type AsnStatus,
  type AsnSummary,
  type CheckIn,
  type CreateAsn,
  type DiscrepancyReport,
  type ListResponse,
  type Receive,
  type UpdateAsn,
} from '@wms/shared';
import { withTx, type Db, type DbExecutor } from '../../db/client.js';
import { commandTx } from '../../lib/command-tx.js';
import { BusinessRuleError, ForbiddenError } from '../../lib/errors.js';
import {
  assertVersion,
  duplicateError,
  iso,
  notFound,
  referenceNotFound,
  ruleViolation,
  tenantOf,
} from '../../lib/guards.js';
import { decodeIdCursor, toIdPage } from '../../lib/keyset.js';
import type { RequestContext } from '../../lib/request-context.js';
import { recordAudit } from '../audit/audit.repository.js';
import { postMovement } from '../inventory/inventory.posting.js';
import { findLocation } from '../masterdata/locations/location.repository.js';
import { findPartner } from '../masterdata/partners/partner.repository.js';
import { findWarehouse } from '../masterdata/warehouses/warehouse.repository.js';
import { insertTasks } from '../tasks/task.repository.js';
import {
  asnTaskCounts,
  findAsn,
  findAsnLineByItem,
  findAsnView,
  findItemsByIds,
  findQuarantineBin,
  findReceiptLine,
  goodStockToPutAway,
  insertAsn,
  insertReceiptLine,
  listAsnLinesView,
  listAsns,
  listReceiptLinesView,
  markReceiptVoided,
  replaceAsnLines,
  updateAsn,
  usableStorageBins,
  type AsnLineViewRow,
  type AsnRow,
  type AsnSummaryRow,
} from './inbound.repository.js';

/**
 * Inbound use cases (Phase 5, ADR-0018). The service owns the ASN state machine
 * (@wms/shared ASN_TRANSITIONS); every command:
 *
 *   1. locks the ASN row (SELECT … FOR UPDATE) — first lock of the inbound lock order
 *   2. checks the status allows the action          → 422 ASN_INVALID_STATE otherwise
 *   3. does its work; stock changes go through postMovement() (the single write path)
 *   4. bumps the ASN version and writes an audit row
 * all in one transaction, which also stores the Idempotency-Key response when there is one.
 */
export interface InboundService {
  list(ctx: RequestContext, query: AsnListQuery): Promise<ListResponse<AsnSummary>>;
  get(ctx: RequestContext, id: string): Promise<Asn>;
  create(ctx: RequestContext, input: CreateAsn): Promise<Asn>;
  update(ctx: RequestContext, id: string, input: UpdateAsn): Promise<Asn>;
  cancel(ctx: RequestContext, id: string, version: number): Promise<Asn>;
  checkIn(ctx: RequestContext, id: string, input: CheckIn): Promise<Asn>;
  receive(ctx: RequestContext, id: string, input: Receive): Promise<Asn>;
  voidReceipt(ctx: RequestContext, id: string, receiptLineId: string): Promise<Asn>;
  complete(ctx: RequestContext, id: string): Promise<Asn>;
  discrepancies(ctx: RequestContext, id: string): Promise<DiscrepancyReport>;
}

// ------------------------------------------------------------------ mapping

function toSummary(row: AsnSummaryRow): AsnSummary {
  return {
    id: row.id,
    asnNumber: row.asnNumber,
    status: row.status,
    supplier: { id: row.supplierId, code: row.supplierCode, name: row.supplierName },
    warehouse: { id: row.warehouseId, code: row.warehouseCode },
    expectedDate: row.expectedDate,
    lineCount: row.lineCount,
    expectedTotal: row.expectedTotal,
    receivedTotal: row.receivedTotal,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** Read-back of one ASN with lines, receipts and putaway progress. */
async function loadAsn(exec: DbExecutor, orgId: string, id: string): Promise<Asn> {
  const head = await findAsnView(exec, orgId, id);
  if (!head) throw notFound('ASN');
  // Sequential: inside a transaction `exec` is one connection, which runs one query at a time.
  const lines = await listAsnLinesView(exec, orgId, id);
  const receipts = await listReceiptLinesView(exec, orgId, id);
  const tasks = await asnTaskCounts(exec, orgId, id);
  return {
    ...toSummary(head),
    notes: head.notes,
    carrier: head.carrier,
    trailerNo: head.trailerNo,
    dockLocation:
      head.dockLocationId && head.dockCode
        ? { id: head.dockLocationId, code: head.dockCode }
        : null,
    arrivedAt: head.arrivedAt ? iso(head.arrivedAt) : null,
    receivedAt: head.receivedAt ? iso(head.receivedAt) : null,
    closedAt: head.closedAt ? iso(head.closedAt) : null,
    cancelledAt: head.cancelledAt ? iso(head.cancelledAt) : null,
    lines,
    receipts: receipts.map((r) => ({
      id: r.id,
      asnLineId: r.asnLineId,
      itemId: r.itemId,
      sku: r.sku,
      qty: r.qty,
      condition: r.condition,
      location: { id: r.locationId, code: r.locationCode },
      movementId: r.movementId,
      note: r.note,
      receivedBy: r.receivedBy,
      createdAt: iso(r.createdAt),
      voidedAt: r.voidedAt ? iso(r.voidedAt) : null,
      voidedBy: r.voidedBy,
    })),
    tasks,
  };
}

function toDiscrepancyLines(lines: AsnLineViewRow[]) {
  return lines.map((l) => ({
    asnLineId: l.id,
    lineNo: l.lineNo,
    sku: l.sku,
    itemName: l.itemName,
    expected: l.expectedQty,
    good: l.receivedGood,
    damaged: l.receivedDamaged,
    variance: l.receivedGood + l.receivedDamaged - l.expectedQty,
    flags: discrepancyFlags(l.expectedQty, l.receivedGood, l.receivedDamaged),
  }));
}

// ------------------------------------------------------------------ rules

const label = (s: AsnStatus) => ASN_STATUS_LABELS[s];

/** 422 ASN_INVALID_STATE with a sentence a warehouse user understands. */
function invalidState(asn: AsnRow, action: string, allowed: readonly AsnStatus[]) {
  const when = allowed.map(label).join(' or ');
  return new BusinessRuleError(ErrorCode.ASN_INVALID_STATE, {
    detail: `${asn.asnNumber} is ${label(asn.status)}; ${action} is only possible while it is ${when}.`,
    context: { status: asn.status, action },
  });
}

function assertStatus(asn: AsnRow, action: string, allowed: readonly AsnStatus[]): void {
  if (!allowed.includes(asn.status)) throw invalidState(asn, action, allowed);
}

function assertTransition(asn: AsnRow, to: AsnStatus, action: string): void {
  if (!canAsnTransition(asn.status, to)) {
    const allowed = (Object.keys(ASN_STATUS_LABELS) as AsnStatus[]).filter((s) =>
      canAsnTransition(s, to),
    );
    throw invalidState(asn, action, allowed);
  }
}

async function requireSupplier(exec: DbExecutor, orgId: string, id: string): Promise<void> {
  const supplier = await findPartner(exec, orgId, id);
  if (!supplier) throw referenceNotFound('body.supplierId', 'Supplier not found.');
  if (supplier.type !== 'SUPPLIER') {
    throw ruleViolation(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      'body.supplierId',
      `${supplier.code} is a customer, not a supplier.`,
    );
  }
  if (!supplier.isActive) {
    throw ruleViolation(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      'body.supplierId',
      `${supplier.code} is inactive.`,
    );
  }
}

async function requireItems(
  exec: DbExecutor,
  orgId: string,
  lines: Array<{ itemId: string }>,
): Promise<void> {
  const found = new Map(
    (
      await findItemsByIds(
        exec,
        orgId,
        lines.map((l) => l.itemId),
      )
    ).map((i) => [i.id, i]),
  );
  lines.forEach((line, i) => {
    const item = found.get(line.itemId);
    const path = `body.lines.${i}.itemId`;
    if (!item) throw referenceNotFound(path, 'Item not found.');
    if (!item.isActive) {
      throw ruleViolation(ErrorCode.BUSINESS_RULE_VIOLATION, path, `${item.sku} is inactive.`);
    }
  });
}

export function createInboundService(db: Db): InboundService {
  async function audit(
    exec: DbExecutor,
    ctx: RequestContext,
    action: string,
    asn: AsnRow,
    details: Record<string, unknown> = {},
  ): Promise<void> {
    const { orgId, userId } = tenantOf(ctx);
    await recordAudit(exec, ctx, {
      action: `inbound.asn.${action}`,
      orgId,
      actorUserId: userId,
      entityType: 'asn',
      entityId: asn.id,
      details: { asnNumber: asn.asnNumber, ...details },
    });
  }

  /** Lock the ASN (first lock of the inbound lock order) or 404. */
  async function lockAsn(exec: DbExecutor, orgId: string, id: string): Promise<AsnRow> {
    const asn = await findAsn(exec, orgId, id, true);
    if (!asn) throw notFound('ASN');
    return asn;
  }

  return {
    async list(ctx, query) {
      const { orgId } = tenantOf(ctx);
      const rows = await listAsns(db, orgId, {
        q: query.q,
        status: query.status,
        supplierId: query.supplierId,
        warehouseId: query.warehouseId,
        beforeId: decodeIdCursor(query.cursor),
        limit: query.limit,
      });
      return toIdPage(rows.map(toSummary), query.limit);
    },

    async get(ctx, id) {
      return loadAsn(db, tenantOf(ctx).orgId, id);
    },

    async create(ctx, input) {
      const { orgId, userId } = tenantOf(ctx);
      try {
        return await withTx(db, async (tx) => {
          await requireSupplier(tx, orgId, input.supplierId);
          const warehouse = await findWarehouse(tx, orgId, input.warehouseId);
          if (!warehouse) throw referenceNotFound('body.warehouseId', 'Warehouse not found.');
          if (!warehouse.isActive) {
            throw ruleViolation(
              ErrorCode.BUSINESS_RULE_VIOLATION,
              'body.warehouseId',
              `${warehouse.code} is inactive.`,
            );
          }
          await requireItems(tx, orgId, input.lines);

          const asn = await insertAsn(tx, {
            orgId,
            asnNumber: input.asnNumber,
            supplierId: input.supplierId,
            warehouseId: input.warehouseId,
            expectedDate: input.expectedDate,
            notes: input.notes,
            createdBy: userId,
          });
          await replaceAsnLines(tx, orgId, asn.id, input.lines);
          await audit(tx, ctx, 'created', asn, { lines: input.lines.length });
          ctx.log.info({ asnId: asn.id, asnNumber: asn.asnNumber }, 'ASN created');
          return loadAsn(tx, orgId, asn.id);
        });
      } catch (err) {
        throw (
          duplicateError(
            err,
            'asns_org_number_uq',
            'body.asnNumber',
            `${input.asnNumber} already exists.`,
          ) ?? err
        );
      }
    },

    async update(ctx, id, input) {
      const { orgId } = tenantOf(ctx);
      return withTx(db, async (tx) => {
        const asn = await lockAsn(tx, orgId, id);
        assertVersion('ASN', asn.version, input.version);
        assertStatus(asn, 'editing', ['OPEN']);
        if (input.supplierId !== undefined) await requireSupplier(tx, orgId, input.supplierId);
        if (input.lines) {
          await requireItems(tx, orgId, input.lines);
          await replaceAsnLines(tx, orgId, id, input.lines);
        }
        const updated = await updateAsn(tx, orgId, id, {
          ...(input.supplierId !== undefined ? { supplierId: input.supplierId } : {}),
          ...(input.expectedDate !== undefined ? { expectedDate: input.expectedDate } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
        });
        await audit(tx, ctx, 'updated', updated, {
          fields: Object.keys(input).filter((k) => k !== 'version'),
        });
        return loadAsn(tx, orgId, id);
      });
    },

    async cancel(ctx, id, version) {
      const { orgId } = tenantOf(ctx);
      return withTx(db, async (tx) => {
        const asn = await lockAsn(tx, orgId, id);
        assertVersion('ASN', asn.version, version);
        assertTransition(asn, 'CANCELLED', 'cancelling');
        const updated = await updateAsn(tx, orgId, id, {
          status: 'CANCELLED',
          cancelledAt: new Date(),
        });
        await audit(tx, ctx, 'cancelled', updated);
        return loadAsn(tx, orgId, id);
      });
    },

    async checkIn(ctx, id, input) {
      const { orgId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const asn = await lockAsn(tx, orgId, id);
        assertTransition(asn, 'ARRIVED', 'checking in');

        const path = 'body.dockLocationId';
        const dock = await findLocation(tx, orgId, input.dockLocationId);
        if (!dock || dock.warehouseId !== asn.warehouseId) {
          throw referenceNotFound(path, 'Dock door not found in this ASN’s warehouse.');
        }
        if (!dock.isActive) {
          throw ruleViolation(ErrorCode.BUSINESS_RULE_VIOLATION, path, `${dock.code} is inactive.`);
        }
        if (dock.kind !== 'BIN' || dock.type !== 'RECEIVING') {
          throw ruleViolation(
            ErrorCode.INVALID_LOCATION_TYPE,
            path,
            `${dock.code} is a ${dock.type} ${dock.kind.toLowerCase()}; trucks check in at a RECEIVING bin (dock door).`,
          );
        }

        const updated = await updateAsn(tx, orgId, id, {
          status: 'ARRIVED',
          carrier: input.carrier,
          trailerNo: input.trailerNo,
          dockLocationId: dock.id,
          arrivedAt: new Date(),
        });
        await audit(tx, ctx, 'checked_in', updated, {
          carrier: input.carrier,
          trailerNo: input.trailerNo,
          dock: dock.code,
        });
        ctx.log.info({ asnId: id, dock: dock.code }, 'ASN checked in');
        return loadAsn(tx, orgId, id);
      });
    },

    async receive(ctx, id, input) {
      const { orgId, userId } = tenantOf(ctx);
      return commandTx(db, ctx, 201, async (tx) => {
        const asn = await lockAsn(tx, orgId, id);
        assertStatus(asn, 'receiving', ASN_RECEIVABLE);

        const line = await findAsnLineByItem(tx, orgId, id, input.itemId);
        if (!line) {
          const [item] = await findItemsByIds(tx, orgId, [input.itemId]);
          if (!item) throw referenceNotFound('body.itemId', 'Item not found.');
          throw ruleViolation(
            ErrorCode.ITEM_NOT_ON_ASN,
            'body.itemId',
            `${item.sku} is not on ${asn.asnNumber}. Receive it on its own ASN, or ask a manager to adjust stock.`,
          );
        }

        // GOOD waits at the dock door for putaway; DAMAGED goes straight to quarantine.
        let destination: string;
        if (input.condition === 'GOOD') {
          destination = asn.dockLocationId!; // guaranteed by asns_checked_in_ck once ARRIVED
        } else {
          const quarantine = await findQuarantineBin(tx, orgId, asn.warehouseId);
          if (!quarantine) {
            throw ruleViolation(
              ErrorCode.INVALID_LOCATION_TYPE,
              'body.condition',
              'This warehouse has no active QUARANTINE bin for damaged goods. Ask a manager to create one.',
            );
          }
          destination = quarantine.id;
        }

        const posted = await postMovement(tx, ctx, {
          type: 'RECEIPT',
          reference: asn.asnNumber,
          note: input.note,
          lines: [
            {
              locationId: destination,
              itemId: input.itemId,
              qtyDelta: input.qty,
              fields: { item: 'body.itemId', qty: 'body.qty' },
            },
          ],
        });
        await insertReceiptLine(tx, {
          orgId,
          asnId: id,
          asnLineId: line.id,
          itemId: input.itemId,
          qty: input.qty,
          condition: input.condition,
          locationId: destination,
          movementId: posted.movementId,
          note: input.note,
          receivedBy: userId,
        });
        // First receipt moves ARRIVED → RECEIVING; every receipt bumps the version so open
        // screens can tell their copy is stale.
        await updateAsn(tx, orgId, id, asn.status === 'ARRIVED' ? { status: 'RECEIVING' } : {});
        ctx.log.info(
          { asnId: id, movementId: posted.movementId, qty: input.qty, condition: input.condition },
          'goods received',
        );
        return loadAsn(tx, orgId, id);
      });
    },

    async voidReceipt(ctx, id, receiptLineId) {
      const { orgId, userId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const asn = await lockAsn(tx, orgId, id);
        assertStatus(asn, 'voiding a receipt', ASN_RECEIVABLE);
        const receipt = await findReceiptLine(tx, orgId, id, receiptLineId);
        if (!receipt) throw notFound('Receipt line');
        // A void removes stock, so it is not a free-for-all (Phase 10 security review, L2): the
        // person who received the line may undo their own mis-scan; anyone else's needs a
        // supervisor (inbound:manage). Otherwise inbound:receive would be a back door around
        // inventory:adjust.
        const mayVoidOthers = ctx.auth?.permissions.includes(Permission.INBOUND_MANAGE) ?? false;
        if (receipt.receivedBy !== userId && !mayVoidOthers) {
          throw new ForbiddenError({
            detail: 'Only the person who received this line, or a supervisor, can void it.',
          });
        }
        if (receipt.voidedAt) {
          throw new BusinessRuleError(ErrorCode.BUSINESS_RULE_VIOLATION, {
            detail: 'This receipt line is already voided.',
          });
        }
        // History is never edited: the void is an opposite RECEIPT movement. If the stock has
        // already left the bin, postMovement refuses with INSUFFICIENT_STOCK.
        const posted = await postMovement(tx, ctx, {
          type: 'RECEIPT',
          reference: asn.asnNumber,
          note: 'Void of a receipt line',
          lines: [
            { locationId: receipt.locationId, itemId: receipt.itemId, qtyDelta: -receipt.qty },
          ],
        });
        await markReceiptVoided(tx, orgId, receipt.id, {
          voidedBy: userId,
          voidMovementId: posted.movementId,
        });
        const updated = await updateAsn(tx, orgId, id, {});
        await audit(tx, ctx, 'receipt_voided', updated, {
          receiptLineId: receipt.id,
          qty: receipt.qty,
          condition: receipt.condition,
        });
        return loadAsn(tx, orgId, id);
      });
    },

    async complete(ctx, id) {
      const { orgId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const asn = await lockAsn(tx, orgId, id);
        assertStatus(asn, 'completing receiving', ASN_RECEIVABLE);

        // One PUTAWAY task per item × bin of GOOD stock at the dock. Suggest the home bin
        // when it is an active STORAGE bin in this warehouse; otherwise the operator chooses.
        const stock = (await goodStockToPutAway(tx, orgId, id)).filter((s) => s.qty > 0);
        const homes = [
          ...new Set(stock.flatMap((s) => (s.homeLocationId ? [s.homeLocationId] : []))),
        ];
        const usable = await usableStorageBins(tx, orgId, asn.warehouseId, homes);
        const created = await insertTasks(
          tx,
          stock.map((s) => ({
            orgId,
            type: 'PUTAWAY' as const,
            warehouseId: asn.warehouseId,
            itemId: s.itemId,
            qty: s.qty,
            fromLocationId: s.locationId,
            suggestedLocationId:
              s.homeLocationId && usable.has(s.homeLocationId) ? s.homeLocationId : null,
            asnId: id,
          })),
        );

        // Nothing to put away (all short or all damaged) → the ASN is finished right away.
        const now = new Date();
        const next: AsnStatus = created.length > 0 ? 'RECEIVED' : 'CLOSED';
        const updated = await updateAsn(tx, orgId, id, {
          status: next,
          receivedAt: now,
          ...(next === 'CLOSED' ? { closedAt: now } : {}),
        });
        const lines = toDiscrepancyLines(await listAsnLinesView(tx, orgId, id));
        await audit(tx, ctx, 'completed', updated, {
          putawayTasks: created.length,
          discrepancies: lines
            .filter((l) => l.flags.length > 0)
            .map((l) => ({ sku: l.sku, variance: l.variance, damaged: l.damaged, flags: l.flags })),
        });
        if (next === 'CLOSED')
          await audit(tx, ctx, 'closed', updated, { reason: 'nothing to put away' });
        ctx.log.info(
          { asnId: id, putawayTasks: created.length, status: next },
          'receiving completed',
        );
        return loadAsn(tx, orgId, id);
      });
    },

    async discrepancies(ctx, id) {
      const { orgId } = tenantOf(ctx);
      const head = await findAsnView(db, orgId, id);
      if (!head) throw notFound('ASN');
      const lines = toDiscrepancyLines(await listAsnLinesView(db, orgId, id));
      return {
        asnId: head.id,
        asnNumber: head.asnNumber,
        status: head.status,
        supplier: `${head.supplierCode} — ${head.supplierName}`,
        lines,
        totals: {
          expected: lines.reduce((n, l) => n + l.expected, 0),
          good: lines.reduce((n, l) => n + l.good, 0),
          damaged: lines.reduce((n, l) => n + l.damaged, 0),
        },
        clean: lines.every((l) => l.flags.length === 0),
      };
    },
  };
}
