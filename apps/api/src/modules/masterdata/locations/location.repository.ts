import { and, asc, count, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbExecutor } from '../../../db/client.js';
import { locations, warehouses } from '../../../db/schema/index.js';
import { afterCursor, type Cursor } from '../../../lib/keyset.js';
import { containsAny } from '../../../lib/search.js';

export type LocationRow = typeof locations.$inferSelect;
type LocationKind = LocationRow['kind'];
type LocationType = LocationRow['type'];

/** A location plus the codes of its warehouse and parent: what the API returns. */
export type LocationViewRow = LocationRow & { warehouseCode: string; parentCode: string | null };

const parent = alias(locations, 'parent');

/** SELECT location.*, warehouse.code, parent.code: two joins on indexed keys. */
function viewQuery(exec: DbExecutor) {
  return exec
    .select({
      id: locations.id,
      orgId: locations.orgId,
      warehouseId: locations.warehouseId,
      parentId: locations.parentId,
      code: locations.code,
      name: locations.name,
      kind: locations.kind,
      type: locations.type,
      path: locations.path,
      isActive: locations.isActive,
      version: locations.version,
      createdAt: locations.createdAt,
      updatedAt: locations.updatedAt,
      warehouseCode: warehouses.code,
      parentCode: parent.code,
    })
    .from(locations)
    .innerJoin(
      warehouses,
      and(eq(warehouses.orgId, locations.orgId), eq(warehouses.id, locations.warehouseId)),
    )
    .leftJoin(parent, and(eq(parent.orgId, locations.orgId), eq(parent.id, locations.parentId)));
}

export interface LocationListFilter {
  q?: string | undefined;
  isActive?: boolean | undefined;
  warehouseId?: string | undefined;
  kind?: LocationKind | undefined;
  type?: LocationType | undefined;
  cursor?: Cursor | undefined;
  limit: number;
}

export function listLocations(
  exec: DbExecutor,
  orgId: string,
  f: LocationListFilter,
): Promise<LocationViewRow[]> {
  return viewQuery(exec)
    .where(
      and(
        eq(locations.orgId, orgId),
        f.warehouseId ? eq(locations.warehouseId, f.warehouseId) : undefined,
        f.kind ? eq(locations.kind, f.kind) : undefined,
        f.type ? eq(locations.type, f.type) : undefined,
        f.isActive === undefined ? undefined : eq(locations.isActive, f.isActive),
        containsAny(f.q, [locations.code, locations.name]),
        afterCursor(locations.code, locations.id, f.cursor),
      ),
    )
    .orderBy(asc(locations.code), asc(locations.id))
    .limit(f.limit + 1);
}

export async function findLocationView(
  exec: DbExecutor,
  orgId: string,
  id: string,
): Promise<LocationViewRow | undefined> {
  const [row] = await viewQuery(exec).where(and(eq(locations.orgId, orgId), eq(locations.id, id)));
  return row;
}

/**
 * Plain row, optionally locked:
 *  - 'update' for read-modify-write of this location;
 *  - 'share' when it is a PARENT we are adding a child to: concurrent children may be added,
 *    but nobody can deactivate it until we commit (deactivation takes FOR UPDATE).
 */
export async function findLocation(
  exec: DbExecutor,
  orgId: string,
  id: string,
  lock?: 'update' | 'share',
): Promise<LocationRow | undefined> {
  const query = exec
    .select()
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  return row;
}

export async function findLocationByCode(
  exec: DbExecutor,
  orgId: string,
  warehouseId: string,
  code: string,
  lock?: 'update' | 'share',
): Promise<LocationRow | undefined> {
  const query = exec
    .select()
    .from(locations)
    .where(
      and(
        eq(locations.orgId, orgId),
        eq(locations.warehouseId, warehouseId),
        eq(locations.code, code),
      ),
    );
  const [row] = lock ? await query.for(lock) : await query;
  return row;
}

export async function countActiveChildren(
  exec: DbExecutor,
  orgId: string,
  id: string,
): Promise<number> {
  const [row] = await exec
    .select({ n: count() })
    .from(locations)
    .where(
      and(eq(locations.orgId, orgId), eq(locations.parentId, id), eq(locations.isActive, true)),
    );
  return row?.n ?? 0;
}

export async function insertLocation(
  exec: DbExecutor,
  values: typeof locations.$inferInsert,
): Promise<LocationRow> {
  const [row] = await exec.insert(locations).values(values).returning();
  if (!row) throw new Error('insert locations returned no row');
  return row;
}

export async function updateLocation(
  exec: DbExecutor,
  orgId: string,
  id: string,
  set: Partial<Pick<LocationRow, 'name' | 'type' | 'isActive'>>,
): Promise<LocationRow> {
  const [row] = await exec
    .update(locations)
    .set({ ...set, version: sql`${locations.version} + 1` })
    .where(and(eq(locations.orgId, orgId), eq(locations.id, id)))
    .returning();
  if (!row) throw new Error('update locations returned no row');
  return row;
}
