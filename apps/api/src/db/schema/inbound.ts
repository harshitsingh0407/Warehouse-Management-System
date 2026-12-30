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
 * Inbound (Phase 5, ADR-0018): what a supplier announced and what actually arrived.
 *
 *   asns            one row per announced delivery; also holds the check-in (one truck per ASN)
 *   asn_lines       item × expected qty
 *   receipt_lines   what was counted at the dock; each row points at the RECEIPT movement in
 *                   the ledger that put the stock in a bin (movement_id)
 *
 * Received totals are NOT stored on asn_lines: they are SUM(receipt_lines) on read, so there
 * is no second copy of a number that could drift. Stock itself lives only in the ledger.
 *
 * Tenant safety as before: composite foreign keys (org_id, …). The dock door uses
 * (org_id, warehouse_id, dock_location_id) → locations(org_id, warehouse_id, id), so the
 * database itself refuses a dock door from another warehouse.
 */

const orgIdColumn = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });
const tsz = (name: string) => timestamp(name, { withTimezone: true });
const CODE_CHECK = `'^[A-Z0-9][A-Z0-9._-]{0,39}$'`;

export const ASN_STATUSES = [
  'OPEN',
  'ARRIVED',
  'RECEIVING',
  'RECEIVED',
  'CLOSED',
  'CANCELLED',
] as const;
export const RECEIPT_CONDITIONS = ['GOOD', 'DAMAGED'] as const;

export const asns = pgTable(
  'asns',
  {
    id: id(),
    orgId: orgIdColumn(),
    asnNumber: text('asn_number').notNull(),
    supplierId: uuid('supplier_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    status: text('status', { enum: ASN_STATUSES }).notNull().default('OPEN'),
    expectedDate: date('expected_date', { mode: 'string' }),
    notes: text('notes'),
    // Check-in (set when the truck arrives)
    carrier: text('carrier'),
    trailerNo: text('trailer_no'),
    dockLocationId: uuid('dock_location_id'),
    arrivedAt: tsz('arrived_at'),
    receivedAt: tsz('received_at'),
    closedAt: tsz('closed_at'),
    cancelledAt: tsz('cancelled_at'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('asns_org_number_uq').on(t.orgId, t.asnNumber),
    unique('asns_org_id_uq').on(t.orgId, t.id),
    // List screens: newest first (UUIDv7 ids are time-ordered, so id DESC = newest first).
    index('asns_org_id_desc_idx').on(t.orgId, t.id.desc()),
    index('asns_org_status_idx').on(t.orgId, t.status, t.id.desc()),
    foreignKey({
      name: 'asns_supplier_fk',
      columns: [t.orgId, t.supplierId],
      foreignColumns: [partners.orgId, partners.id],
    }),
    foreignKey({
      name: 'asns_warehouse_fk',
      columns: [t.orgId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.id],
    }),
    foreignKey({
      name: 'asns_dock_location_fk',
      columns: [t.orgId, t.warehouseId, t.dockLocationId],
      foreignColumns: [locations.orgId, locations.warehouseId, locations.id],
    }),
    check('asns_number_ck', sql.raw(`asn_number ~ ${CODE_CHECK}`)),
    check(
      'asns_status_ck',
      sql.raw(`status IN ('OPEN','ARRIVED','RECEIVING','RECEIVED','CLOSED','CANCELLED')`),
    ),
    // Once checked in, the ASN must say where and when the truck arrived.
    check(
      'asns_checked_in_ck',
      sql.raw(
        `status IN ('OPEN','CANCELLED') OR (dock_location_id IS NOT NULL AND arrived_at IS NOT NULL AND carrier IS NOT NULL)`,
      ),
    ),
  ],
);

export const asnLines = pgTable(
  'asn_lines',
  {
    id: id(),
    orgId: orgIdColumn(),
    asnId: uuid('asn_id').notNull(),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id').notNull(),
    expectedQty: integer('expected_qty').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('asn_lines_org_id_uq').on(t.orgId, t.id),
    uniqueIndex('asn_lines_asn_line_no_uq').on(t.asnId, t.lineNo),
    // One line per item: receiving finds "the" line for a scanned item.
    uniqueIndex('asn_lines_asn_item_uq').on(t.asnId, t.itemId),
    foreignKey({
      name: 'asn_lines_asn_fk',
      columns: [t.orgId, t.asnId],
      foreignColumns: [asns.orgId, asns.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'asn_lines_item_fk',
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
    }),
    check('asn_lines_qty_ck', sql.raw(`expected_qty > 0`)),
  ],
);

export const receiptLines = pgTable(
  'receipt_lines',
  {
    id: id(),
    orgId: orgIdColumn(),
    asnId: uuid('asn_id').notNull(),
    asnLineId: uuid('asn_line_id').notNull(),
    itemId: uuid('item_id').notNull(),
    qty: integer('qty').notNull(),
    condition: text('condition', { enum: RECEIPT_CONDITIONS }).notNull(),
    locationId: uuid('location_id').notNull(),
    /** The RECEIPT movement that put this stock into `location_id`. */
    movementId: uuid('movement_id').notNull(),
    note: text('note'),
    receivedBy: uuid('received_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    // Void = an opposite RECEIPT movement; the row stays, marked, so the history is complete.
    voidedAt: tsz('voided_at'),
    voidedBy: uuid('voided_by').references(() => users.id, { onDelete: 'set null' }),
    voidMovementId: uuid('void_movement_id'),
  },
  (t) => [
    index('receipt_lines_org_asn_idx').on(t.orgId, t.asnId, t.id),
    foreignKey({
      name: 'receipt_lines_asn_fk',
      columns: [t.orgId, t.asnId],
      foreignColumns: [asns.orgId, asns.id],
    }),
    foreignKey({
      name: 'receipt_lines_asn_line_fk',
      columns: [t.orgId, t.asnLineId],
      foreignColumns: [asnLines.orgId, asnLines.id],
    }),
    foreignKey({
      name: 'receipt_lines_item_fk',
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
    }),
    foreignKey({
      name: 'receipt_lines_location_fk',
      columns: [t.orgId, t.locationId],
      foreignColumns: [locations.orgId, locations.id],
    }),
    check('receipt_lines_qty_ck', sql.raw(`qty > 0`)),
    check('receipt_lines_condition_ck', sql.raw(`condition IN ('GOOD','DAMAGED')`)),
    check('receipt_lines_void_ck', sql.raw(`(voided_at IS NULL) = (void_movement_id IS NULL)`)),
  ],
);
