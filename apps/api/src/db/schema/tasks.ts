import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './columns.js';
import { counts } from './counts.js';
import { organizations, users } from './identity.js';
import { asns } from './inbound.js';
import { items, locations, warehouses } from './master-data.js';
import { allocations, orders } from './outbound.js';

/**
 * Work tasks (Phase 5, ADR-0019; PICK added in Phase 6, ADR-0021; COUNT in Phase 7, ADR-0022).
 * One generic table for operator work. A task says what to move, from where, and where the
 * system suggests; completing it posts the movement and records where it really went (and why,
 * if that differs). A COUNT task only names a bin: item, qty and target stay empty, and
 * completing it records count_lines instead of moving stock.
 *
 * Every location column uses (org_id, warehouse_id, location_id) → locations(org_id,
 * warehouse_id, id): a task can never point at a bin in another warehouse.
 */

const orgIdColumn = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });

export const TASK_TYPES = ['PUTAWAY', 'PICK', 'COUNT'] as const;
export const TASK_STATUSES = ['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED'] as const;
export const OVERRIDE_REASONS = ['BIN_FULL', 'BIN_DAMAGED', 'BIN_BLOCKED', 'OTHER'] as const;

export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    orgId: orgIdColumn(),
    type: text('type', { enum: TASK_TYPES }).notNull(),
    status: text('status', { enum: TASK_STATUSES }).notNull().default('OPEN'),
    warehouseId: uuid('warehouse_id').notNull(),
    /** Null only for COUNT tasks (tasks_item_ck). */
    itemId: uuid('item_id'),
    qty: integer('qty'),
    fromLocationId: uuid('from_location_id').notNull(),
    suggestedLocationId: uuid('suggested_location_id'),
    toLocationId: uuid('to_location_id'),
    overrideReason: text('override_reason', { enum: OVERRIDE_REASONS }),
    note: text('note'),
    asnId: uuid('asn_id'),
    /** PICK: the order and the reservation this task fulfils. */
    orderId: uuid('order_id'),
    allocationId: uuid('allocation_id'),
    /** COUNT: the cycle count this bin belongs to. */
    countId: uuid('count_id'),
    assignedTo: uuid('assigned_to').references(() => users.id, { onDelete: 'set null' }),
    /** The MOVE posted on completion. */
    movementId: uuid('movement_id'),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    // Work lists: "open tasks", newest first (UUIDv7 id order), and "my tasks".
    index('tasks_org_status_idx').on(t.orgId, t.status, t.id.desc()),
    index('tasks_org_assignee_idx').on(t.orgId, t.assignedTo, t.status),
    index('tasks_org_asn_idx').on(t.orgId, t.asnId),
    index('tasks_org_order_idx').on(t.orgId, t.orderId),
    index('tasks_org_count_idx').on(t.orgId, t.countId),
    foreignKey({
      name: 'tasks_warehouse_fk',
      columns: [t.orgId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.id],
    }),
    foreignKey({
      name: 'tasks_item_fk',
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
    }),
    foreignKey({
      name: 'tasks_from_location_fk',
      columns: [t.orgId, t.warehouseId, t.fromLocationId],
      foreignColumns: [locations.orgId, locations.warehouseId, locations.id],
    }),
    foreignKey({
      name: 'tasks_suggested_location_fk',
      columns: [t.orgId, t.warehouseId, t.suggestedLocationId],
      foreignColumns: [locations.orgId, locations.warehouseId, locations.id],
    }),
    foreignKey({
      name: 'tasks_to_location_fk',
      columns: [t.orgId, t.warehouseId, t.toLocationId],
      foreignColumns: [locations.orgId, locations.warehouseId, locations.id],
    }),
    foreignKey({
      name: 'tasks_asn_fk',
      columns: [t.orgId, t.asnId],
      foreignColumns: [asns.orgId, asns.id],
    }),
    foreignKey({
      name: 'tasks_order_fk',
      columns: [t.orgId, t.orderId],
      foreignColumns: [orders.orgId, orders.id],
    }),
    foreignKey({
      name: 'tasks_allocation_fk',
      columns: [t.orgId, t.allocationId],
      foreignColumns: [allocations.orgId, allocations.id],
    }),
    foreignKey({
      name: 'tasks_count_fk',
      columns: [t.orgId, t.countId],
      foreignColumns: [counts.orgId, counts.id],
    }),
    check('tasks_type_ck', sql.raw(`type IN ('PUTAWAY','PICK','COUNT')`)),
    // Every task says what it is for: a putaway belongs to an ASN, a pick to an order line's
    // reservation, a count to a cycle count.
    check(
      'tasks_source_ck',
      sql.raw(
        `(type = 'PUTAWAY' AND asn_id IS NOT NULL) OR (type = 'PICK' AND order_id IS NOT NULL AND allocation_id IS NOT NULL) OR (type = 'COUNT' AND count_id IS NOT NULL)`,
      ),
    ),
    check('tasks_status_ck', sql.raw(`status IN ('OPEN','IN_PROGRESS','DONE','CANCELLED')`)),
    // Moving work names an item and a quantity; a count names neither (the operator finds out).
    check(
      'tasks_item_ck',
      sql.raw(
        `(type = 'COUNT' AND item_id IS NULL AND qty IS NULL) OR (type <> 'COUNT' AND item_id IS NOT NULL AND qty > 0)`,
      ),
    ),
    check(
      'tasks_override_reason_ck',
      sql.raw(
        `override_reason IS NULL OR override_reason IN ('BIN_FULL','BIN_DAMAGED','BIN_BLOCKED','OTHER')`,
      ),
    ),
    // A finished task has a completion time; a finished MOVING task also says where the stock
    // went and which movement moved it (a count moves nothing: its result is in count_lines).
    check(
      'tasks_done_ck',
      sql.raw(
        `status <> 'DONE' OR (completed_at IS NOT NULL AND (type = 'COUNT' OR (to_location_id IS NOT NULL AND movement_id IS NOT NULL)))`,
      ),
    ),
  ],
);
