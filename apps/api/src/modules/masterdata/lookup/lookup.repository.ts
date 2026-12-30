import { and, asc, eq, like, type AnyColumn, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../../../db/client.js';
import { itemBarcodes, items, locations, partners, warehouses } from '../../../db/schema/index.js';
import { escapeLike } from '../../../lib/search.js';

/**
 * One small, indexed query per record type. Codes are stored UPPER-CASE, so the comparison is
 * a plain `=` (exact, what a scanner needs) or `LIKE 'A-01%'` (prefix, for typeahead).
 */
export type MatchMode = 'exact' | 'prefix';

function matches(column: AnyColumn, code: string, mode: MatchMode): SQL {
  return mode === 'exact' ? eq(column, code) : like(column, `${escapeLike(code)}%`);
}

export function itemsBySku(
  exec: DbExecutor,
  orgId: string,
  code: string,
  mode: MatchMode,
  limit: number,
) {
  return exec
    .select({
      id: items.id,
      code: items.sku,
      name: items.name,
      isActive: items.isActive,
      homeCode: locations.code,
    })
    .from(items)
    .leftJoin(
      locations,
      and(eq(locations.orgId, items.orgId), eq(locations.id, items.homeLocationId)),
    )
    .where(and(eq(items.orgId, orgId), matches(items.sku, code, mode)))
    .orderBy(asc(items.sku))
    .limit(limit);
}

export function itemsByBarcode(
  exec: DbExecutor,
  orgId: string,
  code: string,
  mode: MatchMode,
  limit: number,
) {
  return exec
    .select({
      id: items.id,
      code: items.sku,
      name: items.name,
      isActive: items.isActive,
      barcode: itemBarcodes.barcode,
    })
    .from(itemBarcodes)
    .innerJoin(items, and(eq(items.orgId, itemBarcodes.orgId), eq(items.id, itemBarcodes.itemId)))
    .where(and(eq(itemBarcodes.orgId, orgId), matches(itemBarcodes.barcode, code, mode)))
    .orderBy(asc(itemBarcodes.barcode))
    .limit(limit);
}

/** Searches every warehouse of the org: the same code can exist in two sites (both returned). */
export function locationsByCode(
  exec: DbExecutor,
  orgId: string,
  code: string,
  mode: MatchMode,
  limit: number,
) {
  return exec
    .select({
      id: locations.id,
      code: locations.code,
      name: locations.name,
      kind: locations.kind,
      type: locations.type,
      path: locations.path,
      isActive: locations.isActive,
      warehouseCode: warehouses.code,
    })
    .from(locations)
    .innerJoin(
      warehouses,
      and(eq(warehouses.orgId, locations.orgId), eq(warehouses.id, locations.warehouseId)),
    )
    .where(and(eq(locations.orgId, orgId), matches(locations.code, code, mode)))
    .orderBy(asc(locations.code), asc(warehouses.code))
    .limit(limit);
}

export function warehousesByCode(
  exec: DbExecutor,
  orgId: string,
  code: string,
  mode: MatchMode,
  limit: number,
) {
  return exec
    .select({
      id: warehouses.id,
      code: warehouses.code,
      name: warehouses.name,
      timezone: warehouses.timezone,
      isActive: warehouses.isActive,
    })
    .from(warehouses)
    .where(and(eq(warehouses.orgId, orgId), matches(warehouses.code, code, mode)))
    .orderBy(asc(warehouses.code))
    .limit(limit);
}

export function partnersByCode(
  exec: DbExecutor,
  orgId: string,
  code: string,
  mode: MatchMode,
  limit: number,
) {
  return exec
    .select({
      id: partners.id,
      code: partners.code,
      name: partners.name,
      type: partners.type,
      isActive: partners.isActive,
    })
    .from(partners)
    .where(and(eq(partners.orgId, orgId), matches(partners.code, code, mode)))
    .orderBy(asc(partners.code))
    .limit(limit);
}
