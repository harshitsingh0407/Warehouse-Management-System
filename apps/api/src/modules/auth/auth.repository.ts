import { and, eq, isNull, sql } from 'drizzle-orm';
import type { DbExecutor } from '../../db/client.js';
import {
  memberships,
  organizations,
  refreshTokens,
  users,
  type RevokeReason,
} from '../../db/schema/index.js';

/**
 * Repository: the ONLY layer that knows SQL/table names for auth. Functions are plain and
 * small; transactions are decided by the service, which passes a `tx` as the executor.
 */

export type UserRow = typeof users.$inferSelect;
export type RefreshTokenRow = typeof refreshTokens.$inferSelect;

export interface MembershipWithOrg {
  role: (typeof memberships.$inferSelect)['role'];
  /** The membership itself (per-organization deactivation, ADR-0032). */
  isActive: boolean;
  org: { id: string; code: string; name: string; isActive: boolean };
}

const membershipWithOrg = {
  role: memberships.role,
  isActive: memberships.isActive,
  org: {
    id: organizations.id,
    code: organizations.code,
    name: organizations.name,
    isActive: organizations.isActive,
  },
};

export async function findUserByEmail(
  exec: DbExecutor,
  email: string,
): Promise<UserRow | undefined> {
  // lower(email) = lower($1) matches the users_email_lower_uq expression index.
  const [row] = await exec
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = lower(${email})`)
    .limit(1);
  return row;
}

export async function findUserById(exec: DbExecutor, id: string): Promise<UserRow | undefined> {
  const [row] = await exec.select().from(users).where(eq(users.id, id)).limit(1);
  return row;
}

/**
 * All organizations the user may sign in to: active organizations where their membership is
 * active. A membership deactivated by that organization's admin is simply not offered.
 */
export async function findMembershipsForUser(
  exec: DbExecutor,
  userId: string,
): Promise<MembershipWithOrg[]> {
  return exec
    .select(membershipWithOrg)
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.isActive, true),
        eq(organizations.isActive, true),
      ),
    )
    .orderBy(organizations.code);
}

/** One membership, active or not (callers check `isActive` and `org.isActive`). */
export async function findMembership(
  exec: DbExecutor,
  userId: string,
  orgId: string,
): Promise<MembershipWithOrg | undefined> {
  const [row] = await exec
    .select(membershipWithOrg)
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .where(and(eq(memberships.userId, userId), eq(memberships.orgId, orgId)))
    .limit(1);
  return row;
}

export async function touchLastLogin(exec: DbExecutor, userId: string, at: Date): Promise<void> {
  await exec.update(users).set({ lastLoginAt: at }).where(eq(users.id, userId));
}

/**
 * Replace a user's password hash. `temporary: true` (admin reset, CLI) marks it as one the user
 * must replace; `false` (the user chose it) clears that flag and records when.
 */
export async function setPassword(
  exec: DbExecutor,
  userId: string,
  values: { passwordHash: string; temporary: boolean; at: Date },
): Promise<void> {
  await exec
    .update(users)
    .set({
      passwordHash: values.passwordHash,
      mustChangePassword: values.temporary,
      passwordChangedAt: values.temporary ? null : values.at,
    })
    .where(eq(users.id, userId));
}

/**
 * Revoke every still-active session of a user: in all organizations (password changed or
 * reset), or in one organization only (membership deactivated there).
 */
export async function revokeAllForUser(
  exec: DbExecutor,
  userId: string,
  reason: RevokeReason,
  at: Date,
  options: { orgId?: string } = {},
): Promise<number> {
  const rows = await exec
    .update(refreshTokens)
    .set({ revokedAt: at, revokedReason: reason })
    .where(
      and(
        eq(refreshTokens.userId, userId),
        isNull(refreshTokens.revokedAt),
        options.orgId ? eq(refreshTokens.orgId, options.orgId) : undefined,
      ),
    )
    .returning({ id: refreshTokens.id });
  return rows.length;
}

export async function insertRefreshToken(
  exec: DbExecutor,
  values: typeof refreshTokens.$inferInsert,
): Promise<RefreshTokenRow> {
  const [row] = await exec.insert(refreshTokens).values(values).returning();
  if (!row) throw new Error('insert into refresh_tokens returned no row');
  return row;
}

/**
 * Find a refresh token by hash and LOCK its row (SELECT … FOR UPDATE) until the transaction
 * ends. If two requests present the same token at the same moment, the second waits here,
 * then sees it already rotated — so a token can never be exchanged twice.
 */
export async function findRefreshTokenForUpdate(
  exec: DbExecutor,
  tokenHash: string,
): Promise<RefreshTokenRow | undefined> {
  const [row] = await exec
    .select()
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, tokenHash))
    .limit(1)
    .for('update');
  return row;
}

export async function findRefreshTokenByHash(
  exec: DbExecutor,
  tokenHash: string,
): Promise<RefreshTokenRow | undefined> {
  const [row] = await exec
    .select()
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, tokenHash))
    .limit(1);
  return row;
}

export async function markRotated(
  exec: DbExecutor,
  id: string,
  replacedById: string,
  at: Date,
): Promise<void> {
  await exec
    .update(refreshTokens)
    .set({ revokedAt: at, revokedReason: 'rotated', replacedById })
    .where(eq(refreshTokens.id, id));
}

/** Revoke every still-active token of a login session. Returns how many were revoked. */
export async function revokeFamily(
  exec: DbExecutor,
  familyId: string,
  reason: Exclude<RevokeReason, 'rotated'>,
  at: Date,
): Promise<number> {
  const rows = await exec
    .update(refreshTokens)
    .set({ revokedAt: at, revokedReason: reason })
    .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)))
    .returning({ id: refreshTokens.id });
  return rows.length;
}
