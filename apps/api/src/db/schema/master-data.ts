import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './columns.js';
import { organizations } from './identity.js';

/**
 * Master data: the slowly-changing reference records every transaction points at.
 *
 *   warehouses 1─* locations (self-referencing tree: zone → aisle → rack → level → bin)
 *   items 1─* item_barcodes        items *─1 locations (home bin)
 *   partners (suppliers + customers)
 *
 * TENANT SAFETY IN THE SCHEMA ITSELF. Every child table references its parent with a
 * COMPOSITE foreign key that includes org_id, e.g. locations(org_id, warehouse_id) →
 * warehouses(org_id, id). A location therefore cannot point at another tenant's warehouse,
 * even if application code had a bug. (Each parent has a UNIQUE (org_id, id) to allow this.)
 *
 * Common columns: org_id, code (UPPER-CASE, unique per org or per warehouse), is_active
 * (master data is deactivated, never deleted — history references it), version (optimistic
 * concurrency, ADR-0013), created_at, updated_at.
 */

const CODE_CHECK = `'^[A-Z0-9][A-Z0-9._-]{0,39}$'`;

const orgIdColumn = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });
const version = () => integer('version').notNull().default(1);
const isActive = () => boolean('is_active').notNull().default(true);

export const warehouses = pgTable(
  'warehouses',
  {
    id: id(),
    orgId: orgIdColumn(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    timezone: text('timezone').notNull().default('UTC'),
    isActive: isActive(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('warehouses_org_code_uq').on(t.orgId, t.code),
    // Target of composite FKs. A UNIQUE *constraint* (not just an index) so it exists inside
    // CREATE TABLE, before any foreign key that references it is added.
    unique('warehouses_org_id_uq').on(t.orgId, t.id),
    check('warehouses_code_ck', sql.raw(`code ~ ${CODE_CHECK}`)),
  ],
);

export const LOCATION_KINDS = ['ZONE', 'AISLE', 'RACK', 'LEVEL', 'BIN'] as const;
export const LOCATION_TYPES = [
  'RECEIVING',
  'STORAGE',
  'STAGING',
  'SHIPPING',
  'QUARANTINE',
] as const;

export const locations = pgTable(
  'locations',
  {
    id: id(),
    orgId: orgIdColumn(),
    warehouseId: uuid('warehouse_id').notNull(),
    parentId: uuid('parent_id'),
    code: text('code').notNull(),
    name: text('name'),
    kind: text('kind', { enum: LOCATION_KINDS }).notNull(),
    type: text('type', { enum: LOCATION_TYPES }).notNull(),
    /** Materialised path of codes from the root, e.g. "A/A-01/A-01-02". */
    path: text('path').notNull(),
    isActive: isActive(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Codes repeat across warehouses (every site can have an "A-01-02"), not within one.
    uniqueIndex('locations_org_wh_code_uq').on(t.orgId, t.warehouseId, t.code),
    unique('locations_org_id_uq').on(t.orgId, t.id),
    unique('locations_org_wh_id_uq').on(t.orgId, t.warehouseId, t.id),
    // Lookup by scanned code across all warehouses of the org.
    index('locations_org_code_idx').on(t.orgId, t.code),
    // Subtree queries: WHERE path LIKE 'A/A-01/%'. text_pattern_ops makes LIKE-prefix use the
    // index regardless of the database collation.
    index('locations_org_wh_path_idx').on(t.orgId, t.warehouseId, t.path.op('text_pattern_ops')),
    foreignKey({
      name: 'locations_warehouse_fk',
      columns: [t.orgId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.id],
    }),
    // Parent must be in the SAME org AND the SAME warehouse. A NULL parent_id skips the check
    // (MATCH SIMPLE): that's a root location.
    foreignKey({
      name: 'locations_parent_fk',
      columns: [t.orgId, t.warehouseId, t.parentId],
      foreignColumns: [t.orgId, t.warehouseId, t.id],
    }),
    check('locations_code_ck', sql.raw(`code ~ ${CODE_CHECK}`)),
    check('locations_kind_ck', sql.raw(`kind IN ('ZONE','AISLE','RACK','LEVEL','BIN')`)),
    check(
      'locations_type_ck',
      sql.raw(`type IN ('RECEIVING','STORAGE','STAGING','SHIPPING','QUARANTINE')`),
    ),
    check('locations_not_own_parent_ck', sql.raw(`parent_id IS NULL OR parent_id <> id`)),
  ],
);

export const items = pgTable(
  'items',
  {
    id: id(),
    orgId: orgIdColumn(),
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    uom: text('uom', { enum: ['EA'] })
      .notNull()
      .default('EA'),
    homeLocationId: uuid('home_location_id'),
    isActive: isActive(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('items_org_sku_uq').on(t.orgId, t.sku),
    unique('items_org_id_uq').on(t.orgId, t.id),
    foreignKey({
      name: 'items_home_location_fk',
      columns: [t.orgId, t.homeLocationId],
      foreignColumns: [locations.orgId, locations.id],
    }),
    check('items_sku_ck', sql.raw(`sku ~ ${CODE_CHECK}`)),
    check('items_uom_ck', sql.raw(`uom IN ('EA')`)),
  ],
);

/**
 * Several barcodes per item (manufacturer EAN, supplier code, our own label). A barcode
 * identifies exactly one item within an organization: the primary key guarantees it.
 */
export const itemBarcodes = pgTable(
  'item_barcodes',
  {
    orgId: orgIdColumn(),
    itemId: uuid('item_id').notNull(),
    barcode: text('barcode').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'item_barcodes_pk', columns: [t.orgId, t.barcode] }),
    index('item_barcodes_item_idx').on(t.orgId, t.itemId),
    foreignKey({
      name: 'item_barcodes_item_fk',
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
    }).onDelete('cascade'),
    check('item_barcodes_barcode_ck', sql.raw(`barcode ~ '^[A-Z0-9-]{4,64}$'`)),
  ],
);

export const PARTNER_TYPES = ['SUPPLIER', 'CUSTOMER'] as const;

export const partners = pgTable(
  'partners',
  {
    id: id(),
    orgId: orgIdColumn(),
    type: text('type', { enum: PARTNER_TYPES }).notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    email: text('email'),
    phone: text('phone'),
    addressLine1: text('address_line1'),
    city: text('city'),
    postalCode: text('postal_code'),
    country: text('country'),
    isActive: isActive(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('partners_org_code_uq').on(t.orgId, t.code),
    unique('partners_org_id_uq').on(t.orgId, t.id),
    index('partners_org_type_idx').on(t.orgId, t.type, t.code),
    check('partners_code_ck', sql.raw(`code ~ ${CODE_CHECK}`)),
    check('partners_type_ck', sql.raw(`type IN ('SUPPLIER','CUSTOMER')`)),
    check('partners_country_ck', sql.raw(`country IS NULL OR country ~ '^[A-Z]{2}$'`)),
  ],
);
