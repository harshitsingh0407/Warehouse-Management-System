import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { DbExecutor } from '../../../db/client.js';
import { itemBarcodes, items, locations, warehouses } from '../../../db/schema/index.js';
import { afterCursor, type Cursor } from '../../../lib/keyset.js';
import { containsAny, escapeLike } from '../../../lib/search.js';

export type ItemRow = typeof items.$inferSelect;

/** An item with its home bin's codes and its barcodes: what the API returns. */
export type ItemViewRow = ItemRow & {
  homeLocationCode: string | null;
  homeWarehouseCode: string | null;
  barcodes: string[];
};

/**
 * Barcodes come back as one array per item via a correlated sub-select. That avoids both the
 * "N+1 queries" trap (one query per item) and duplicate item rows from a plain JOIN.
 */
const barcodesOf = sql<string[]>`coalesce((
  select array_agg(${itemBarcodes.barcode} order by ${itemBarcodes.barcode})
  from ${itemBarcodes}
  where ${itemBarcodes.orgId} = ${items.orgId} and ${itemBarcodes.itemId} = ${items.id}
), '{}')`;

function viewQuery(exec: DbExecutor) {
  return exec
    .select({
      id: items.id,
      orgId: items.orgId,
      sku: items.sku,
      name: items.name,
      description: items.description,
      uom: items.uom,
      homeLocationId: items.homeLocationId,
      isActive: items.isActive,
      version: items.version,
      createdAt: items.createdAt,
      updatedAt: items.updatedAt,
      homeLocationCode: locations.code,
      homeWarehouseCode: warehouses.code,
      barcodes: barcodesOf,
    })
    .from(items)
    .leftJoin(
      locations,
      and(eq(locations.orgId, items.orgId), eq(locations.id, items.homeLocationId)),
    )
    .leftJoin(
      warehouses,
      and(eq(warehouses.orgId, locations.orgId), eq(warehouses.id, locations.warehouseId)),
    );
}

export interface ItemListFilter {
  q?: string | undefined;
  isActive?: boolean | undefined;
  cursor?: Cursor | undefined;
  limit: number;
}

export function listItems(
  exec: DbExecutor,
  orgId: string,
  f: ItemListFilter,
): Promise<ItemViewRow[]> {
  // `q` also matches a barcode exactly-or-by-prefix, so pasting a barcode into the search
  // box finds its item.
  const byBarcode = f.q
    ? sql`exists (select 1 from ${itemBarcodes}
         where ${itemBarcodes.orgId} = ${items.orgId} and ${itemBarcodes.itemId} = ${items.id}
           and ${itemBarcodes.barcode} like ${`${escapeLike(f.q.toUpperCase())}%`})`
    : undefined;
  const text = containsAny(f.q, [items.sku, items.name]);

  return viewQuery(exec)
    .where(
      and(
        eq(items.orgId, orgId),
        f.isActive === undefined ? undefined : eq(items.isActive, f.isActive),
        text && byBarcode ? sql`(${text} or ${byBarcode})` : undefined,
        afterCursor(items.sku, items.id, f.cursor),
      ),
    )
    .orderBy(asc(items.sku), asc(items.id))
    .limit(f.limit + 1);
}

export async function findItemView(
  exec: DbExecutor,
  orgId: string,
  id: string,
): Promise<ItemViewRow | undefined> {
  const [row] = await viewQuery(exec).where(and(eq(items.orgId, orgId), eq(items.id, id)));
  return row;
}

export async function findItem(
  exec: DbExecutor,
  orgId: string,
  id: string,
  lock = false,
): Promise<ItemRow | undefined> {
  const query = exec
    .select()
    .from(items)
    .where(and(eq(items.orgId, orgId), eq(items.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export async function findItemBySku(
  exec: DbExecutor,
  orgId: string,
  sku: string,
  lock = false,
): Promise<ItemRow | undefined> {
  const query = exec
    .select()
    .from(items)
    .where(and(eq(items.orgId, orgId), eq(items.sku, sku)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export async function listBarcodes(exec: DbExecutor, orgId: string, itemId: string) {
  const rows = await exec
    .select({ barcode: itemBarcodes.barcode })
    .from(itemBarcodes)
    .where(and(eq(itemBarcodes.orgId, orgId), eq(itemBarcodes.itemId, itemId)))
    .orderBy(asc(itemBarcodes.barcode));
  return rows.map((r) => r.barcode);
}

/** Which of `barcodes` already belong to a DIFFERENT item, and to which SKU. */
export function findBarcodeOwners(
  exec: DbExecutor,
  orgId: string,
  barcodes: string[],
  exceptItemId?: string,
) {
  if (barcodes.length === 0) return Promise.resolve([]);
  return exec
    .select({ barcode: itemBarcodes.barcode, sku: items.sku })
    .from(itemBarcodes)
    .innerJoin(items, and(eq(items.orgId, itemBarcodes.orgId), eq(items.id, itemBarcodes.itemId)))
    .where(
      and(
        eq(itemBarcodes.orgId, orgId),
        inArray(itemBarcodes.barcode, barcodes),
        exceptItemId ? ne(itemBarcodes.itemId, exceptItemId) : undefined,
      ),
    );
}

export async function insertItem(
  exec: DbExecutor,
  values: typeof items.$inferInsert,
): Promise<ItemRow> {
  const [row] = await exec.insert(items).values(values).returning();
  if (!row) throw new Error('insert items returned no row');
  return row;
}

/** Replace the item's barcode set: delete all, insert the new list (same transaction). */
export async function replaceBarcodes(
  exec: DbExecutor,
  orgId: string,
  itemId: string,
  barcodes: string[],
): Promise<void> {
  await exec
    .delete(itemBarcodes)
    .where(and(eq(itemBarcodes.orgId, orgId), eq(itemBarcodes.itemId, itemId)));
  if (barcodes.length > 0) {
    await exec.insert(itemBarcodes).values(barcodes.map((barcode) => ({ orgId, itemId, barcode })));
  }
}

export async function updateItem(
  exec: DbExecutor,
  orgId: string,
  id: string,
  set: Partial<Pick<ItemRow, 'name' | 'description' | 'homeLocationId' | 'isActive'>>,
): Promise<ItemRow> {
  const [row] = await exec
    .update(items)
    .set({ ...set, version: sql`${items.version} + 1` })
    .where(and(eq(items.orgId, orgId), eq(items.id, id)))
    .returning();
  if (!row) throw new Error('update items returned no row');
  return row;
}
