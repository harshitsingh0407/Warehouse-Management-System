import { sql } from 'drizzle-orm';
import {
  check,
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
import { items, locations, warehouses } from './master-data.js';
// counts ⇄ tasks import each other; safe because Drizzle resolves `references(() => …)` and
// table constraints lazily, after both modules have loaded.
import { tasks } from './tasks.js';

/**
 * Cycle counts (Phase 7, ADR-0022).
 *
 *   counts        one row per count request (CC-0001): warehouse, status, milestones
 *   count_lines   one row per item counted in a bin, per attempt: the expected SNAPSHOT taken
 *                 when the count was submitted, the counted quantity and the variance. A
 *                 recount adds new lines (attempt + 1) and marks the old ones SUPERSEDED, so
 *                 nothing is overwritten.
 *
 * Which bins belong to a count is the set of its COUNT tasks (tasks.count_id): one task per
 * bin per attempt. Tenant safety as before: composite foreign keys including org_id, and the
 * warehouse for bins.
 */

const orgIdColumn = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });
const tsz = (name: string) => timestamp(name, { withTimezone: true });

export const COUNT_STATUSES = ['COUNTING', 'REVIEW', 'CLOSED', 'CANCELLED'] as const;
export const COUNT_LINE_STATUSES = ['COUNTED', 'APPROVED', 'SUPERSEDED'] as const;

export const counts = pgTable(
  'counts',
  {
    id: id(),
    orgId: orgIdColumn(),
    /** Generated per organization: CC-0001, CC-0002… (org_sequences, ADR-0023). */
    countNumber: text('count_number').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    status: text('status', { enum: COUNT_STATUSES }).notNull().default('COUNTING'),
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    reviewAt: tsz('review_at'),
    closedAt: tsz('closed_at'),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    cancelledAt: tsz('cancelled_at'),
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('counts_org_number_uq').on(t.orgId, t.countNumber),
    unique('counts_org_id_uq').on(t.orgId, t.id),
    index('counts_org_id_desc_idx').on(t.orgId, t.id.desc()),
    index('counts_org_status_idx').on(t.orgId, t.status, t.id.desc()),
    foreignKey({
      name: 'counts_warehouse_fk',
      columns: [t.orgId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.id],
    }),
    check('counts_status_ck', sql.raw(`status IN ('COUNTING','REVIEW','CLOSED','CANCELLED')`)),
    // A closed count says when and by whom it was approved.
    check(
      'counts_closed_ck',
      sql.raw(`status <> 'CLOSED' OR (closed_at IS NOT NULL AND approved_by IS NOT NULL)`),
    ),
  ],
);

export const countLines = pgTable(
  'count_lines',
  {
    id: id(),
    orgId: orgIdColumn(),
    countId: uuid('count_id').notNull(),
    /** The COUNT task (bin × attempt) this line was submitted with. */
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id),
    attempt: integer('attempt').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    locationId: uuid('location_id').notNull(),
    itemId: uuid('item_id').notNull(),
    /** On hand in the bin when the count was submitted (same transaction, under lock). */
    expectedQty: integer('expected_qty').notNull(),
    countedQty: integer('counted_qty').notNull(),
    status: text('status', { enum: COUNT_LINE_STATUSES }).notNull().default('COUNTED'),
    countedBy: uuid('counted_by').references(() => users.id, { onDelete: 'set null' }),
    countedAt: tsz('counted_at').notNull(),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: tsz('approved_at'),
    /** The ADJUSTMENT posted on approval (null when the variance was 0). */
    movementId: uuid('movement_id'),
    createdAt: createdAt(),
  },
  (t) => [
    // One line per item per bin per attempt.
    uniqueIndex('count_lines_task_item_uq').on(t.taskId, t.itemId),
    index('count_lines_org_count_idx').on(t.orgId, t.countId, t.locationId, t.attempt),
    foreignKey({
      name: 'count_lines_count_fk',
      columns: [t.orgId, t.countId],
      foreignColumns: [counts.orgId, counts.id],
    }),
    foreignKey({
      name: 'count_lines_location_fk',
      columns: [t.orgId, t.warehouseId, t.locationId],
      foreignColumns: [locations.orgId, locations.warehouseId, locations.id],
    }),
    foreignKey({
      name: 'count_lines_item_fk',
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
    }),
    check('count_lines_qty_ck', sql.raw(`expected_qty >= 0 AND counted_qty >= 0`)),
    check('count_lines_attempt_ck', sql.raw(`attempt >= 1`)),
    check('count_lines_status_ck', sql.raw(`status IN ('COUNTED','APPROVED','SUPERSEDED')`)),
    // An approved line says who approved it; a variance that was approved has its movement.
    check(
      'count_lines_approved_ck',
      sql.raw(
        `status <> 'APPROVED' OR (approved_at IS NOT NULL AND approved_by IS NOT NULL AND (counted_qty = expected_qty OR movement_id IS NOT NULL))`,
      ),
    ),
  ],
);
