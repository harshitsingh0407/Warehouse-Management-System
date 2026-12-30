import { sql } from 'drizzle-orm';
import type { Role } from '@wms/shared';
import type { Logger } from '../../lib/logger.js';
import { hashPassword } from '../../modules/auth/password.js';
import type { Db } from '../client.js';
import { memberships, organizations, users } from '../schema/index.js';

/**
 * Base seed: the demo organization and one user per role. Data, not code paths, so the demo
 * can show RBAC by simply signing in as different people.
 *
 * Passwords are NOT in the repository. They come from SEED_USER_PASSWORD, which each person
 * sets in their own git-ignored apps/api/.env (and, for the hosted demo, in the platform's
 * secret settings).
 */
export const DEMO_ORG = { code: 'ACME', name: 'Acme Distribution' } as const;

export const DEMO_USERS: ReadonlyArray<{ email: string; displayName: string; role: Role }> = [
  { email: 'admin@acme.example.com', displayName: 'Alex Admin', role: 'admin' },
  { email: 'manager@acme.example.com', displayName: 'Morgan Manager', role: 'manager' },
  { email: 'operator@acme.example.com', displayName: 'Olivia Operator', role: 'operator' },
  { email: 'viewer@acme.example.com', displayName: 'Victor Viewer', role: 'viewer' },
];

export interface SeedResult {
  organizationCreated: boolean;
  usersCreated: number;
}

/**
 * Idempotent: running it twice changes nothing ("insert … on conflict do nothing").
 * It never overwrites an existing user's password; use `pnpm db:reset` for a clean slate.
 * Everything happens in one transaction: a half-seeded database is impossible.
 */
export async function seedBase(db: Db, password: string, logger: Logger): Promise<SeedResult> {
  const passwordHash = await hashPassword(password); // one hash shared by the demo users

  return db.transaction(async (tx) => {
    const insertedOrg = await tx
      .insert(organizations)
      .values(DEMO_ORG)
      .onConflictDoNothing()
      .returning({ id: organizations.id });
    const [org] = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(sql`${organizations.code} = ${DEMO_ORG.code}`);
    if (!org) throw new Error('demo organization missing after insert');

    let usersCreated = 0;
    for (const u of DEMO_USERS) {
      const inserted = await tx
        .insert(users)
        .values({ email: u.email, displayName: u.displayName, passwordHash })
        .onConflictDoNothing()
        .returning({ id: users.id });
      usersCreated += inserted.length;

      const [user] = await tx
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = lower(${u.email})`);
      if (!user) throw new Error(`user ${u.email} missing after insert`);

      await tx
        .insert(memberships)
        .values({ orgId: org.id, userId: user.id, role: u.role })
        .onConflictDoNothing();
      logger.debug({ email: u.email, role: u.role }, 'seeded user');
    }

    return { organizationCreated: insertedOrg.length > 0, usersCreated };
  });
}
