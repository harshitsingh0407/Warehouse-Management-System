import { and, asc, eq, sql } from 'drizzle-orm';
import type { Role } from '@wms/shared';
import type { DbExecutor } from '../../db/client.js';
import { memberships, users } from '../../db/schema/index.js';

/**
 * Tenant-scoped repository: EVERY query takes orgId and filters by it. This is the rule that
 * keeps one client's data invisible to another (ADR-0006). A user of another organization is
 * simply "not found" here.
 */

export interface MemberRow {
  userId: string;
  email: string;
  displayName: string;
  role: Role;
  /** memberships.is_active: per-organization switch (ADR-0032). */
  membershipActive: boolean;
  /** users.is_active: account-wide switch (not changed by organization admins). */
  accountActive: boolean;
  mustChangePassword: boolean;
  /** How many organizations this person belongs to (>1: password shared with others). */
  organizationCount: number;
  lastLoginAt: Date | null;
  createdAt: Date;
}

/**
 * Columns of one member. `organizationCount` is a correlated sub-query on memberships_user_idx:
 * one index lookup per row, cheap even for a few thousand members.
 */
const memberColumns = {
  userId: users.id,
  email: users.email,
  displayName: users.displayName,
  role: memberships.role,
  membershipActive: memberships.isActive,
  accountActive: users.isActive,
  mustChangePassword: users.mustChangePassword,
  organizationCount: sql<number>`(
    SELECT count(*)::int FROM ${memberships} AS m WHERE m.user_id = ${users.id}
  )`.as('organization_count'),
  lastLoginAt: users.lastLoginAt,
  createdAt: memberships.createdAt,
};

export function listMembers(exec: DbExecutor, orgId: string): Promise<MemberRow[]> {
  return exec
    .select(memberColumns)
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.orgId, orgId))
    .orderBy(asc(users.displayName), asc(users.id));
}

export async function findMember(
  exec: DbExecutor,
  orgId: string,
  userId: string,
): Promise<MemberRow | undefined> {
  const [row] = await exec
    .select(memberColumns)
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)))
    .limit(1);
  return row;
}

/**
 * The organization's active admins, with their membership rows LOCKED (SELECT … FOR UPDATE)
 * until the transaction ends. Every change that could remove an admin (role change,
 * deactivation) takes these locks first, so two admins demoting each other at the same moment
 * run one after the other and the second sees the first's result: the organization can never
 * end up with zero admins.
 */
export async function lockActiveAdmins(exec: DbExecutor, orgId: string): Promise<string[]> {
  const rows = await exec
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.role, 'admin'),
        eq(memberships.isActive, true),
      ),
    )
    .orderBy(asc(memberships.userId)) // same lock order everywhere → no deadlocks
    .for('update');
  return rows.map((r) => r.userId);
}

export async function setMemberRole(
  exec: DbExecutor,
  orgId: string,
  userId: string,
  role: Role,
): Promise<void> {
  await exec
    .update(memberships)
    .set({ role })
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
}

export async function setMemberActive(
  exec: DbExecutor,
  orgId: string,
  userId: string,
  isActive: boolean,
): Promise<void> {
  await exec
    .update(memberships)
    .set({ isActive })
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
}
