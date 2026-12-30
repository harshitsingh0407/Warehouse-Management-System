import { and, asc, eq, sql } from 'drizzle-orm';
import type { DbExecutor } from '../../../db/client.js';
import { warehouses } from '../../../db/schema/index.js';
import { afterCursor, type Cursor } from '../../../lib/keyset.js';
import { containsAny } from '../../../lib/search.js';

/**
 * Data access for warehouses. Every function takes `orgId` and puts it in the WHERE clause:
 * the repository is where tenant isolation is enforced in code (the composite FKs enforce it
 * again in the schema). Functions take a DbExecutor so the service decides the transaction.
 */
export type WarehouseRow = typeof warehouses.$inferSelect;

export interface WarehouseListFilter {
  q?: string | undefined;
  isActive?: boolean | undefined;
  cursor?: Cursor | undefined;
  limit: number;
}

export function listWarehouses(exec: DbExecutor, orgId: string, f: WarehouseListFilter) {
  return exec
    .select()
    .from(warehouses)
    .where(
      and(
        eq(warehouses.orgId, orgId),
        f.isActive === undefined ? undefined : eq(warehouses.isActive, f.isActive),
        containsAny(f.q, [warehouses.code, warehouses.name]),
        afterCursor(warehouses.code, warehouses.id, f.cursor),
      ),
    )
    .orderBy(asc(warehouses.code), asc(warehouses.id))
    .limit(f.limit + 1);
}

/** `lock: true` = SELECT … FOR UPDATE: hold the row until the transaction ends (read-modify-write). */
export async function findWarehouse(
  exec: DbExecutor,
  orgId: string,
  id: string,
  lock = false,
): Promise<WarehouseRow | undefined> {
  const query = exec
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.orgId, orgId), eq(warehouses.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export async function findWarehouseByCode(
  exec: DbExecutor,
  orgId: string,
  code: string,
  lock = false,
): Promise<WarehouseRow | undefined> {
  const query = exec
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.orgId, orgId), eq(warehouses.code, code)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export async function insertWarehouse(
  exec: DbExecutor,
  values: typeof warehouses.$inferInsert,
): Promise<WarehouseRow> {
  const [row] = await exec.insert(warehouses).values(values).returning();
  if (!row) throw new Error('insert warehouses returned no row');
  return row;
}

/** Apply changed columns and bump the version in the same statement. */
export async function updateWarehouse(
  exec: DbExecutor,
  orgId: string,
  id: string,
  set: Partial<Pick<WarehouseRow, 'name' | 'timezone' | 'isActive'>>,
): Promise<WarehouseRow> {
  const [row] = await exec
    .update(warehouses)
    .set({ ...set, version: sql`${warehouses.version} + 1` })
    .where(and(eq(warehouses.orgId, orgId), eq(warehouses.id, id)))
    .returning();
  if (!row) throw new Error('update warehouses returned no row');
  return row;
}
