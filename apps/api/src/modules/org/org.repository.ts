import { asc, eq } from 'drizzle-orm';
import type { DbExecutor } from '../../db/client.js';
import { memberships, users } from '../../db/schema/index.js';

/**
 * Tenant-scoped repository: EVERY query takes orgId and filters by it. This is the rule that
 * keeps one client's data invisible to another (ADR-0006). Phase 10 adds PostgreSQL
 * Row-Level Security as a second, database-enforced line of defence.
 */
export function listMembers(exec: DbExecutor, orgId: string) {
  return exec
    .select({
      userId: users.id,
      email: users.email,
      displayName: users.displayName,
      role: memberships.role,
      isActive: users.isActive,
      lastLoginAt: users.lastLoginAt,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.orgId, orgId))
    .orderBy(asc(users.displayName));
}
