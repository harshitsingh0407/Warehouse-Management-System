import { and, asc, eq, sql } from 'drizzle-orm';
import type { DbExecutor } from '../../../db/client.js';
import { partners } from '../../../db/schema/index.js';
import { afterCursor, type Cursor } from '../../../lib/keyset.js';
import { containsAny } from '../../../lib/search.js';

export type PartnerRow = typeof partners.$inferSelect;
type PartnerType = PartnerRow['type'];
export type PartnerColumns = Pick<
  PartnerRow,
  'name' | 'email' | 'phone' | 'addressLine1' | 'city' | 'postalCode' | 'country' | 'isActive'
>;

export interface PartnerListFilter {
  q?: string | undefined;
  isActive?: boolean | undefined;
  type?: PartnerType | undefined;
  cursor?: Cursor | undefined;
  limit: number;
}

export function listPartners(exec: DbExecutor, orgId: string, f: PartnerListFilter) {
  return exec
    .select()
    .from(partners)
    .where(
      and(
        eq(partners.orgId, orgId),
        f.type ? eq(partners.type, f.type) : undefined,
        f.isActive === undefined ? undefined : eq(partners.isActive, f.isActive),
        containsAny(f.q, [partners.code, partners.name]),
        afterCursor(partners.code, partners.id, f.cursor),
      ),
    )
    .orderBy(asc(partners.code), asc(partners.id))
    .limit(f.limit + 1);
}

export async function findPartner(
  exec: DbExecutor,
  orgId: string,
  id: string,
  lock = false,
): Promise<PartnerRow | undefined> {
  const query = exec
    .select()
    .from(partners)
    .where(and(eq(partners.orgId, orgId), eq(partners.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export async function findPartnerByCode(
  exec: DbExecutor,
  orgId: string,
  code: string,
  lock = false,
): Promise<PartnerRow | undefined> {
  const query = exec
    .select()
    .from(partners)
    .where(and(eq(partners.orgId, orgId), eq(partners.code, code)));
  const [row] = lock ? await query.for('update') : await query;
  return row;
}

export async function insertPartner(
  exec: DbExecutor,
  values: typeof partners.$inferInsert,
): Promise<PartnerRow> {
  const [row] = await exec.insert(partners).values(values).returning();
  if (!row) throw new Error('insert partners returned no row');
  return row;
}

export async function updatePartner(
  exec: DbExecutor,
  orgId: string,
  id: string,
  set: Partial<PartnerColumns>,
): Promise<PartnerRow> {
  const [row] = await exec
    .update(partners)
    .set({ ...set, version: sql`${partners.version} + 1` })
    .where(and(eq(partners.orgId, orgId), eq(partners.id, id)))
    .returning();
  if (!row) throw new Error('update partners returned no row');
  return row;
}
