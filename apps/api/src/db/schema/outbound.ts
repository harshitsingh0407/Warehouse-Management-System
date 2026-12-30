import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './columns.js';
import { organizations, users } from './identity.js';
import { items, locations, partners, warehouses } from './master-data.js';

/**
 * Outbound (Phase 6, ADR-0020 / ADR-0021): what a customer ordered and how it left.
 *
 *   orders        one row per sales order (header, status, milestones)
 *   order_lines   item × ordered qty (one line per item)
 *   allocations   reservations: n units of a line's item in one storage bin. While ACTIVE or
 *                 PICKED they are counted in inventory_balances.allocated (of the storage bin,
 *                 then of the staging bin), so nothing else can take those units.
 *   shipments     one per order in v1: carrier, tracking number, the SHIP movement
 *
 * Allocated / picked / shipped totals are NOT stored on lines: they are SUM(allocations) on read.
 * Tenant safety as in Phase 3–5: composite foreign keys that include org_id (and warehouse_id
 * for bins), so an allocation can never point at a bin of another tenant or warehouse.
 */

const orgIdColumn = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });
const tsz = (name: string) => timestamp(name, { withTimezone: true });
const CODE_CHECK = `'^[A-Z0-9][A-Z0-9._-]{0,39}$'`;

export const ORDER_STATUSES = [
  'OPEN',
  'PARTIALLY_ALLOCATED',
  'ALLOCATED',
  'PICKING',
  'PICKED',
  'SHIPPED',
  'CANCELLED',
] as const;
export const ALLOCATION_STATUSES = ['ACTIVE', 'PICKED', 'SHIPPED', 'RELEASED'] as const;

export const orders = pgTable(
  'orders',
  {
    id: id(),
    orgId: orgIdColumn(),
    orderNumber: text('order_number').notNull(),
    customerId: uuid('customer_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    status: text('status', { enum: ORDER_STATUSES }).notNull().default('OPEN'),
    shipBy: date('ship_by', { mode: 'string' }),
    notes: text('notes'),
    allocatedAt: tsz('allocated_at'),
    releasedAt: tsz('released_at'),
    pickedAt: tsz('picked_at'),
    shippedAt: tsz('shipped_at'),
    cancelledAt: tsz('cancelled_at'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('orders_org_number_uq').on(t.orgId, t.orderNumber),
    unique('orders_org_id_uq').on(t.orgId, t.id),
    index('orders_org_id_desc_idx').on(t.orgId, t.id.desc()),
    index('orders_org_status_idx').on(t.orgId, t.status, t.id.desc()),
    foreignKey({
      name: 'orders_customer_fk',
      columns: [t.orgId, t.customerId],
      foreignColumns: [partners.orgId, partners.id],
    }),
    foreignKey({
      name: 'orders_warehouse_fk',
      columns: [t.orgId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.id],
    }),
    check('orders_number_ck', sql.raw(`order_number ~ ${CODE_CHECK}`)),
    check(
      'orders_status_ck',
      sql.raw(
        `status IN ('OPEN','PARTIALLY_ALLOCATED','ALLOCATED','PICKING','PICKED','SHIPPED','CANCELLED')`,
      ),
    ),
    // A shipped order says when it shipped.
    check('orders_shipped_ck', sql.raw(`status <> 'SHIPPED' OR shipped_at IS NOT NULL`)),
  ],
);

export const orderLines = pgTable(
  'order_lines',
  {
    id: id(),
    orgId: orgIdColumn(),
    orderId: uuid('order_id').notNull(),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id').notNull(),
    orderedQty: integer('ordered_qty').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('order_lines_org_id_uq').on(t.orgId, t.id),
    uniqueIndex('order_lines_order_line_no_uq').on(t.orderId, t.lineNo),
    uniqueIndex('order_lines_order_item_uq').on(t.orderId, t.itemId),
    foreignKey({
      name: 'order_lines_order_fk',
      columns: [t.orgId, t.orderId],
      foreignColumns: [orders.orgId, orders.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'order_lines_item_fk',
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
    }),
    check('order_lines_qty_ck', sql.raw(`ordered_qty > 0`)),
  ],
);

export const allocations = pgTable(
  'allocations',
  {
    id: id(),
    orgId: orgIdColumn(),
    orderId: uuid('order_id').notNull(),
    orderLineId: uuid('order_line_id').notNull(),
    itemId: uuid('item_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    /** The storage bin the units are reserved in and picked from. */
    locationId: uuid('location_id').notNull(),
    qty: integer('qty').notNull(),
    status: text('status', { enum: ALLOCATION_STATUSES }).notNull().default('ACTIVE'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('allocations_org_id_uq').on(t.orgId, t.id),
    index('allocations_org_order_idx').on(t.orgId, t.orderId, t.id),
    foreignKey({
      name: 'allocations_order_fk',
      columns: [t.orgId, t.orderId],
      foreignColumns: [orders.orgId, orders.id],
    }),
    foreignKey({
      name: 'allocations_order_line_fk',
      columns: [t.orgId, t.orderLineId],
      foreignColumns: [orderLines.orgId, orderLines.id],
    }),
    foreignKey({
      name: 'allocations_item_fk',
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
    }),
    foreignKey({
      name: 'allocations_location_fk',
      columns: [t.orgId, t.warehouseId, t.locationId],
      foreignColumns: [locations.orgId, locations.warehouseId, locations.id],
    }),
    check('allocations_qty_ck', sql.raw(`qty > 0`)),
    check('allocations_status_ck', sql.raw(`status IN ('ACTIVE','PICKED','SHIPPED','RELEASED')`)),
  ],
);

export const shipments = pgTable(
  'shipments',
  {
    id: id(),
    orgId: orgIdColumn(),
    orderId: uuid('order_id').notNull(),
    carrier: text('carrier').notNull(),
    trackingNo: text('tracking_no'),
    /** The SHIP movement that took the staged units out of stock. */
    movementId: uuid('movement_id').notNull(),
    shippedBy: uuid('shipped_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    // One shipment per order in v1 (several parcels/trucks per order are deferred).
    uniqueIndex('shipments_org_order_uq').on(t.orgId, t.orderId),
    foreignKey({
      name: 'shipments_order_fk',
      columns: [t.orgId, t.orderId],
      foreignColumns: [orders.orgId, orders.id],
    }),
  ],
);
