import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './columns.js';
import { organizations, users } from './identity.js';
import { items, locations } from './master-data.js';

/**
 * Inventory (Phase 4, ADR-0005): an append-only LEDGER plus a maintained BALANCES table.
 *
 *   inventory_transactions   one immutable row per stock change in one bin ("+10 at DOCK-01")
 *   inventory_balances       running totals per (bin, item): on_hand, allocated
 *
 * Both are written ONLY by inventory.post() (modules/inventory/inventory.posting.ts), in one
 * transaction, so SUM(ledger.qty_delta) = balance.on_hand for every bin × item at all times.
 * Migration 0004 adds the trigger that makes the ledger append-only.
 *
 * Tenant safety as in master data: composite foreign keys (org_id, location_id) →
 * locations(org_id, id) and (org_id, item_id) → items(org_id, id). Quantities are whole
 * numbers (v1 counts eaches, UoM 'EA').
 */

const orgIdColumn = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });

export const MOVEMENT_TYPES = ['RECEIPT', 'MOVE', 'ADJUSTMENT', 'PICK', 'SHIP'] as const;
export const ADJUSTMENT_REASONS = [
  'INITIAL_STOCK',
  'FOUND',
  'LOST',
  'DAMAGED',
  'COUNT_VARIANCE',
  'DATA_CORRECTION',
] as const;

export const inventoryBalances = pgTable(
  'inventory_balances',
  {
    id: id(),
    orgId: orgIdColumn(),
    locationId: uuid('location_id').notNull(),
    itemId: uuid('item_id').notNull(),
    onHand: integer('on_hand').notNull().default(0),
    /** Reserved for orders (Phase 6). available = on_hand − allocated. */
    allocated: integer('allocated').notNull().default(0),
    /** +1 on every change: lets a screen tell whether the number it shows is still current. */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // One row per bin × item. Also the ON CONFLICT target used to create a row on first use,
    // and the order in which posting locks rows (location_id, item_id): no deadlocks.
    uniqueIndex('inventory_balances_org_loc_item_uq').on(t.orgId, t.locationId, t.itemId),
    // "Where is SKU-100?" — every bin holding an item.
    index('inventory_balances_org_item_idx').on(t.orgId, t.itemId),
    foreignKey({
      name: 'inventory_balances_location_fk',
      columns: [t.orgId, t.locationId],
      foreignColumns: [locations.orgId, locations.id],
    }),
    foreignKey({
      name: 'inventory_balances_item_fk',
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
    }),
    // The last line of defence: even a buggy service can't create negative or over-allocated stock.
    check('inventory_balances_on_hand_ck', sql.raw(`on_hand >= 0`)),
    check('inventory_balances_allocated_ck', sql.raw(`allocated >= 0 AND allocated <= on_hand`)),
  ],
);

export const inventoryTransactions = pgTable(
  'inventory_transactions',
  {
    id: id(),
    orgId: orgIdColumn(),
    /** Groups the entries of one movement: both legs of a MOVE share it. */
    movementId: uuid('movement_id').notNull(),
    type: text('type', { enum: MOVEMENT_TYPES }).notNull(),
    locationId: uuid('location_id').notNull(),
    itemId: uuid('item_id').notNull(),
    qtyDelta: integer('qty_delta').notNull(),
    /** On hand in this bin right after this entry (running balance, like a bank statement). */
    balanceAfter: integer('balance_after').notNull(),
    reason: text('reason', { enum: ADJUSTMENT_REASONS }),
    note: text('note'),
    /** Source document, e.g. "ASN-1001" (Phase 5+). */
    reference: text('reference'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    // Newest-first history for the tenant, a bin, an item or a movement (keyset on created_at, id).
    index('inventory_tx_org_created_idx').on(t.orgId, t.createdAt.desc(), t.id.desc()),
    index('inventory_tx_org_item_created_idx').on(
      t.orgId,
      t.itemId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index('inventory_tx_org_loc_created_idx').on(
      t.orgId,
      t.locationId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index('inventory_tx_org_movement_idx').on(t.orgId, t.movementId),
    foreignKey({
      name: 'inventory_tx_location_fk',
      columns: [t.orgId, t.locationId],
      foreignColumns: [locations.orgId, locations.id],
    }),
    foreignKey({
      name: 'inventory_tx_item_fk',
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
    }),
    check('inventory_tx_qty_ck', sql.raw(`qty_delta <> 0`)),
    check('inventory_tx_balance_ck', sql.raw(`balance_after >= 0`)),
    check('inventory_tx_type_ck', sql.raw(`type IN ('RECEIPT','MOVE','ADJUSTMENT','PICK','SHIP')`)),
    check(
      'inventory_tx_reason_ck',
      sql.raw(
        `reason IS NULL OR reason IN ('INITIAL_STOCK','FOUND','LOST','DAMAGED','COUNT_VARIANCE','DATA_CORRECTION')`,
      ),
    ),
    // An adjustment without a reason is not allowed: "why did stock change?" must have an answer.
    check(
      'inventory_tx_adjustment_reason_ck',
      sql.raw(`type <> 'ADJUSTMENT' OR reason IS NOT NULL`),
    ),
  ],
);
