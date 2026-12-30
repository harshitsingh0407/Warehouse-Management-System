import {
  canOrderTransition,
  ErrorCode,
  ORDER_ALLOCATABLE,
  ORDER_STATUS_LABELS,
  type CreateOrder,
  type ListResponse,
  type Order,
  type OrderListQuery,
  type OrderStatus,
  type OrderSummary,
  type PackingSlip,
  type ShipOrder,
  type UpdateOrder,
} from '@wms/shared';
import { withTx, type Db, type DbExecutor } from '../../db/client.js';
import { commandTx } from '../../lib/command-tx.js';
import { BusinessRuleError } from '../../lib/errors.js';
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
import { findItemsByIds } from '../inbound/inbound.repository.js';
import {
  balanceKey,
  lockStock,
  postMovement,
  reserveStock,
} from '../inventory/inventory.posting.js';
import { findPartner } from '../masterdata/partners/partner.repository.js';
import { findWarehouse } from '../masterdata/warehouses/warehouse.repository.js';
import { insertTasks } from '../tasks/task.repository.js';
import {
  allocationCandidates,
  findOrder,
  findOrderView,
  findShipmentView,
  findStagingBin,
  insertAllocations,
  insertOrder,
  insertShipment,
  listAllocations,
  listAllocationsView,
  listOrderLinesView,
  listOrders,
  orderTaskCounts,
  replaceOrderLines,
  setAllocationStatus,
  stagedStock,
  updateOrder,
  type OrderRow,
  type OrderSummaryRow,
} from './outbound.repository.js';

/**
 * Outbound use cases (Phase 6, ADR-0020 / ADR-0021). The service owns the order state machine
 * (@wms/shared ORDER_TRANSITIONS); every command:
 *
 *   1. locks the order row (SELECT … FOR UPDATE) — first lock of the outbound lock order
 *   2. checks the status allows the action          → 422 ORDER_INVALID_STATE otherwise
 *   3. does its work; reservations go through reserveStock(), stock through postMovement()
 *   4. bumps the order version and writes an audit row
 * all in one transaction, which also stores the Idempotency-Key response when there is one.
 */
export interface OutboundService {
  list(ctx: RequestContext, query: OrderListQuery): Promise<ListResponse<OrderSummary>>;
  get(ctx: RequestContext, id: string): Promise<Order>;
  create(ctx: RequestContext, input: CreateOrder): Promise<Order>;
  update(ctx: RequestContext, id: string, input: UpdateOrder): Promise<Order>;
  allocate(ctx: RequestContext, id: string): Promise<Order>;
  release(ctx: RequestContext, id: string): Promise<Order>;
  cancel(ctx: RequestContext, id: string, version: number): Promise<Order>;
  ship(ctx: RequestContext, id: string, input: ShipOrder): Promise<Order>;
  packingSlip(ctx: RequestContext, id: string): Promise<PackingSlip>;
}

// ------------------------------------------------------------------ mapping

function toSummary(row: OrderSummaryRow): OrderSummary {
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    status: row.status,
    customer: { id: row.customerId, code: row.customerCode, name: row.customerName },
    warehouse: { id: row.warehouseId, code: row.warehouseCode },
    shipBy: row.shipBy,
    lineCount: row.lineCount,
    orderedTotal: row.orderedTotal,
    allocatedTotal: row.allocatedTotal,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

async function loadShipment(exec: DbExecutor, orgId: string, id: string) {
  const s = await findShipmentView(exec, orgId, id);
  return s
    ? {
        id: s.id,
        carrier: s.carrier,
        trackingNo: s.trackingNo,
        movementId: s.movementId,
        shippedBy: s.shippedBy,
        shippedAt: iso(s.shippedAt),
      }
    : null;
}

/** Read-back of one order with lines, allocations, pick progress and shipment. */
async function loadOrder(exec: DbExecutor, orgId: string, id: string): Promise<Order> {
  const head = await findOrderView(exec, orgId, id);
  if (!head) throw notFound('Order');
  // Sequential on purpose: inside a transaction `exec` is ONE connection, and a connection runs
  // one query at a time (pg queues concurrent ones and is deprecating that). Four small index
  // lookups in a row cost a few milliseconds.
  const lines = await listOrderLinesView(exec, orgId, id);
  const allocs = await listAllocationsView(exec, orgId, id);
  const tasks = await orderTaskCounts(exec, orgId, id);
  const shipment = await loadShipment(exec, orgId, id);
  const at = (d: Date | null) => (d ? iso(d) : null);
  return {
    ...toSummary(head),
    notes: head.notes,
    allocatedAt: at(head.allocatedAt),
    releasedAt: at(head.releasedAt),
    pickedAt: at(head.pickedAt),
    shippedAt: at(head.shippedAt),
    cancelledAt: at(head.cancelledAt),
    lines: lines.map((l) => ({
      id: l.id,
      lineNo: l.lineNo,
      itemId: l.itemId,
      sku: l.sku,
      itemName: l.itemName,
      orderedQty: l.orderedQty,
      allocatedQty: l.allocatedQty,
      pickedQty: l.pickedQty,
      shippedQty: l.shippedQty,
    })),
    allocations: allocs.map((a) => ({
      id: a.id,
      orderLineId: a.orderLineId,
      itemId: a.itemId,
      sku: a.sku,
      location: { id: a.locationId, code: a.locationCode },
      qty: a.qty,
      status: a.status,
      taskId: a.taskId,
      createdAt: iso(a.createdAt),
    })),
    tasks,
    shipment,
  };
}

// ------------------------------------------------------------------ rules

const label = (s: OrderStatus) => ORDER_STATUS_LABELS[s];

/** 422 ORDER_INVALID_STATE with a sentence a warehouse user understands. */
function invalidState(order: OrderRow, action: string, allowed: readonly OrderStatus[]) {
  const when = allowed.map(label).join(' or ');
  return new BusinessRuleError(ErrorCode.ORDER_INVALID_STATE, {
    detail: `${order.orderNumber} is ${label(order.status)}; ${action} is only possible while it is ${when}.`,
    context: { status: order.status, action },
  });
}

function assertStatus(order: OrderRow, action: string, allowed: readonly OrderStatus[]): void {
  if (!allowed.includes(order.status)) throw invalidState(order, action, allowed);
}

function assertTransition(order: OrderRow, to: OrderStatus, action: string): void {
  if (!canOrderTransition(order.status, to)) {
    const allowed = (Object.keys(ORDER_STATUS_LABELS) as OrderStatus[]).filter((s) =>
      canOrderTransition(s, to),
    );
    throw invalidState(order, action, allowed);
  }
}

async function requireCustomer(exec: DbExecutor, orgId: string, id: string): Promise<void> {
  const customer = await findPartner(exec, orgId, id);
  if (!customer) throw referenceNotFound('body.customerId', 'Customer not found.');
  if (customer.type !== 'CUSTOMER') {
    throw ruleViolation(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      'body.customerId',
      `${customer.code} is a supplier, not a customer.`,
    );
  }
  if (!customer.isActive) {
    throw ruleViolation(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      'body.customerId',
      `${customer.code} is inactive.`,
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

export function createOutboundService(db: Db): OutboundService {
  async function audit(
    exec: DbExecutor,
    ctx: RequestContext,
    action: string,
    order: OrderRow,
    details: Record<string, unknown> = {},
  ): Promise<void> {
    const { orgId, userId } = tenantOf(ctx);
    await recordAudit(exec, ctx, {
      action: `outbound.order.${action}`,
      orgId,
      actorUserId: userId,
      entityType: 'order',
      entityId: order.id,
      details: { orderNumber: order.orderNumber, ...details },
    });
  }

  async function lockOrder(exec: DbExecutor, orgId: string, id: string): Promise<OrderRow> {
    const order = await findOrder(exec, orgId, id, true);
    if (!order) throw notFound('Order');
    return order;
  }

  return {
    async list(ctx, query) {
      const { orgId } = tenantOf(ctx);
      const rows = await listOrders(db, orgId, {
        q: query.q,
        status: query.status,
        customerId: query.customerId,
        warehouseId: query.warehouseId,
        beforeId: decodeIdCursor(query.cursor),
        limit: query.limit,
      });
      return toIdPage(rows.map(toSummary), query.limit);
    },

    async get(ctx, id) {
      return loadOrder(db, tenantOf(ctx).orgId, id);
    },

    async create(ctx, input) {
      const { orgId, userId } = tenantOf(ctx);
      try {
        return await withTx(db, async (tx) => {
          await requireCustomer(tx, orgId, input.customerId);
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
          const order = await insertOrder(tx, {
            orgId,
            orderNumber: input.orderNumber,
            customerId: input.customerId,
            warehouseId: input.warehouseId,
            shipBy: input.shipBy,
            notes: input.notes,
            createdBy: userId,
          });
          await replaceOrderLines(tx, orgId, order.id, input.lines);
          await audit(tx, ctx, 'created', order, { lines: input.lines.length });
          ctx.log.info({ orderId: order.id, orderNumber: order.orderNumber }, 'order created');
          return loadOrder(tx, orgId, order.id);
        });
      } catch (err) {
        throw (
          duplicateError(
            err,
            'orders_org_number_uq',
            'body.orderNumber',
            `${input.orderNumber} already exists.`,
          ) ?? err
        );
      }
    },

    async update(ctx, id, input) {
      const { orgId } = tenantOf(ctx);
      return withTx(db, async (tx) => {
        const order = await lockOrder(tx, orgId, id);
        assertVersion('Order', order.version, input.version);
        assertStatus(order, 'editing', ['OPEN']);
        if (input.customerId !== undefined) await requireCustomer(tx, orgId, input.customerId);
        if (input.lines) {
          await requireItems(tx, orgId, input.lines);
          await replaceOrderLines(tx, orgId, id, input.lines);
        }
        const updated = await updateOrder(tx, orgId, id, {
          ...(input.customerId !== undefined ? { customerId: input.customerId } : {}),
          ...(input.shipBy !== undefined ? { shipBy: input.shipBy } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
        });
        await audit(tx, ctx, 'updated', updated, {
          fields: Object.keys(input).filter((k) => k !== 'version'),
        });
        return loadOrder(tx, orgId, id);
      });
    },

    async allocate(ctx, id) {
      const { orgId, userId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const order = await lockOrder(tx, orgId, id);
        assertStatus(order, 'allocating', ORDER_ALLOCATABLE);

        // What each line still needs.
        const lines = (await listOrderLinesView(tx, orgId, id))
          .map((l) => ({ ...l, missing: l.orderedQty - l.allocatedQty }))
          .filter((l) => l.missing > 0);

        // Candidates found without locks, then locked in the global (bin, item) order and
        // re-read: `available` is only trustworthy while we hold the lock.
        const candidates = await allocationCandidates(
          tx,
          orgId,
          order.warehouseId,
          lines.map((l) => l.itemId),
        );
        const locked = await lockStock(tx, ctx, candidates);

        const reservations: Array<{
          orderLineId: string;
          itemId: string;
          locationId: string;
          qty: number;
        }> = [];
        for (const line of lines) {
          let missing = line.missing;
          for (const c of candidates) {
            if (missing === 0) break;
            if (c.itemId !== line.itemId) continue;
            const balance = locked.get(balanceKey(c));
            const available = balance ? balance.onHand - balance.allocated : 0;
            const take = Math.min(available, missing);
            if (take <= 0) continue;
            reservations.push({
              orderLineId: line.id,
              itemId: line.itemId,
              locationId: c.locationId,
              qty: take,
            });
            missing -= take;
          }
          line.missing = missing;
        }

        if (reservations.length === 0) {
          throw new BusinessRuleError(ErrorCode.NOTHING_TO_ALLOCATE, {
            detail:
              order.status === 'OPEN'
                ? `No stock is available for ${order.orderNumber} yet. Receive stock first, then allocate again.`
                : `No more stock has become available for ${order.orderNumber}. Release it as it is, or try again later.`,
          });
        }

        await reserveStock(
          tx,
          ctx,
          reservations.map((r) => ({
            locationId: r.locationId,
            itemId: r.itemId,
            allocatedDelta: r.qty,
          })),
        );
        await insertAllocations(
          tx,
          reservations.map((r) => ({
            orgId,
            orderId: id,
            orderLineId: r.orderLineId,
            itemId: r.itemId,
            warehouseId: order.warehouseId,
            locationId: r.locationId,
            qty: r.qty,
            createdBy: userId,
          })),
        );

        const short = lines.filter((l) => l.missing > 0);
        const next: OrderStatus = short.length === 0 ? 'ALLOCATED' : 'PARTIALLY_ALLOCATED';
        const updated = await updateOrder(tx, orgId, id, {
          status: next,
          allocatedAt: new Date(),
        });
        await audit(tx, ctx, 'allocated', updated, {
          status: next,
          reserved: reservations.map((r) => ({
            itemId: r.itemId,
            locationId: r.locationId,
            qty: r.qty,
          })),
          short: short.map((l) => ({ sku: l.sku, missing: l.missing })),
        });
        ctx.log.info(
          { orderId: id, status: next, allocations: reservations.length },
          'order allocated',
        );
        return loadOrder(tx, orgId, id);
      });
    },

    async release(ctx, id) {
      const { orgId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const order = await lockOrder(tx, orgId, id);
        assertTransition(order, 'PICKING', 'releasing to picking');

        const staging = await findStagingBin(tx, orgId, order.warehouseId);
        if (!staging) {
          throw new BusinessRuleError(ErrorCode.INVALID_LOCATION_TYPE, {
            detail:
              'This warehouse has no active STAGING bin for picked goods. Ask a manager to create one.',
          });
        }
        // One PICK task per reservation: walk to that bin, take that quantity, bring it to staging.
        const active = await listAllocations(tx, orgId, id, ['ACTIVE']);
        const created = await insertTasks(
          tx,
          active.map((a) => ({
            orgId,
            type: 'PICK' as const,
            warehouseId: order.warehouseId,
            itemId: a.itemId,
            qty: a.qty,
            fromLocationId: a.locationId,
            suggestedLocationId: staging.id,
            orderId: id,
            allocationId: a.id,
          })),
        );
        const updated = await updateOrder(tx, orgId, id, {
          status: 'PICKING',
          releasedAt: new Date(),
        });
        await audit(tx, ctx, 'released', updated, {
          pickTasks: created.length,
          staging: staging.code,
          partial: order.status === 'PARTIALLY_ALLOCATED',
        });
        ctx.log.info({ orderId: id, pickTasks: created.length }, 'order released to picking');
        return loadOrder(tx, orgId, id);
      });
    },

    async cancel(ctx, id, version) {
      const { orgId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const order = await lockOrder(tx, orgId, id);
        assertVersion('Order', order.version, version);
        assertTransition(order, 'CANCELLED', 'cancelling');
        // Give every reservation back, so the units are available to other orders again.
        const active = await listAllocations(tx, orgId, id, ['ACTIVE']);
        const perBin = new Map<string, { locationId: string; itemId: string; qty: number }>();
        for (const a of active) {
          const key = balanceKey(a);
          const entry = perBin.get(key) ?? { locationId: a.locationId, itemId: a.itemId, qty: 0 };
          entry.qty += a.qty;
          perBin.set(key, entry);
        }
        await reserveStock(
          tx,
          ctx,
          [...perBin.values()].map((b) => ({
            locationId: b.locationId,
            itemId: b.itemId,
            allocatedDelta: -b.qty,
          })),
        );
        await setAllocationStatus(
          tx,
          orgId,
          active.map((a) => a.id),
          'RELEASED',
        );
        const updated = await updateOrder(tx, orgId, id, {
          status: 'CANCELLED',
          cancelledAt: new Date(),
        });
        await audit(tx, ctx, 'cancelled', updated, {
          releasedUnits: active.reduce((n, a) => n + a.qty, 0),
        });
        return loadOrder(tx, orgId, id);
      });
    },

    async ship(ctx, id, input) {
      const { orgId, userId } = tenantOf(ctx);
      return commandTx(db, ctx, 200, async (tx) => {
        const order = await lockOrder(tx, orgId, id);
        assertTransition(order, 'SHIPPED', 'shipping');

        // Everything picked for this order is waiting (and reserved) in staging; it leaves
        // the building as one SHIP movement that also removes the reservation.
        const staged = (await stagedStock(tx, orgId, id)).filter((s) => s.qty > 0);
        if (staged.length === 0) {
          throw new BusinessRuleError(ErrorCode.ORDER_INVALID_STATE, {
            detail: `Nothing was picked for ${order.orderNumber}, so there is nothing to ship.`,
          });
        }
        const posted = await postMovement(tx, ctx, {
          type: 'SHIP',
          reference: order.orderNumber,
          note: input.trackingNo ? `${input.carrier} ${input.trackingNo}` : input.carrier,
          lines: staged.map((s) => ({
            locationId: s.locationId,
            itemId: s.itemId,
            qtyDelta: -s.qty,
            allocatedDelta: -s.qty,
          })),
        });
        const picked = await listAllocations(tx, orgId, id, ['PICKED']);
        await setAllocationStatus(
          tx,
          orgId,
          picked.map((a) => a.id),
          'SHIPPED',
        );
        await insertShipment(tx, {
          orgId,
          orderId: id,
          carrier: input.carrier,
          trackingNo: input.trackingNo,
          movementId: posted.movementId,
          shippedBy: userId,
        });
        const updated = await updateOrder(tx, orgId, id, {
          status: 'SHIPPED',
          shippedAt: new Date(),
        });
        await audit(tx, ctx, 'shipped', updated, {
          carrier: input.carrier,
          trackingNo: input.trackingNo,
          units: staged.reduce((n, s) => n + s.qty, 0),
        });
        ctx.log.info({ orderId: id, movementId: posted.movementId }, 'order shipped');
        return loadOrder(tx, orgId, id);
      });
    },

    async packingSlip(ctx, id) {
      const { orgId } = tenantOf(ctx);
      const order = await findOrder(db, orgId, id);
      if (!order) throw notFound('Order');
      const [customer, warehouse, lines, shipment] = await Promise.all([
        findPartner(db, orgId, order.customerId),
        findWarehouse(db, orgId, order.warehouseId),
        listOrderLinesView(db, orgId, id),
        loadShipment(db, orgId, id),
      ]);
      const address = [
        customer?.addressLine1,
        [customer?.postalCode, customer?.city].filter(Boolean).join(' '),
        customer?.country,
      ].filter((part): part is string => Boolean(part && part.trim()));
      const slipLines = lines.map((l) => ({
        lineNo: l.lineNo,
        sku: l.sku,
        itemName: l.itemName,
        uom: l.uom,
        ordered: l.orderedQty,
        shipped: l.shippedQty,
        short: l.orderedQty - l.shippedQty,
      }));
      return {
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        warehouse: { code: warehouse?.code ?? '', name: warehouse?.name ?? '' },
        customer: { code: customer?.code ?? '', name: customer?.name ?? '', address },
        shipment,
        lines: slipLines,
        totals: {
          ordered: slipLines.reduce((n, l) => n + l.ordered, 0),
          shipped: slipLines.reduce((n, l) => n + l.shipped, 0),
        },
      };
    },
  };
}
