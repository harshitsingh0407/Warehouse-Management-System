import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { createApp } from '../app.js';
import { createDb, type Db } from '../db/client.js';
import { createPool } from '../db/pool.js';
import { memberships, organizations, users } from '../db/schema/index.js';
import { hashPassword } from '../modules/auth/password.js';
import type { Role } from '@wms/shared';
import { silentLogger, testConfig } from './helpers.js';

/** Set when apps/api/.env (local) or the CI service container provides a test database. */
export const TEST_DB_URL = process.env.DATABASE_URL_TEST;

export interface IntegrationContext {
  pool: pg.Pool;
  db: Db;
  /** Build the real app on the real test DB. `now` lets a test move the clock. */
  app: (options?: {
    now?: () => Date;
    config?: Record<string, string>;
  }) => ReturnType<typeof createApp>;
  close: () => Promise<void>;
}

export function createIntegrationContext(): IntegrationContext {
  if (!TEST_DB_URL) throw new Error('DATABASE_URL_TEST is not set');
  const pool = createPool(testConfig(), silentLogger, TEST_DB_URL);
  const db = createDb(pool);
  return {
    pool,
    db,
    app: (options = {}) =>
      createApp({
        config: testConfig(options.config),
        logger: silentLogger,
        db,
        pingDatabase: async () => {
          await pool.query('SELECT 1');
        },
        ...(options.now ? { now: options.now } : {}),
      }),
    close: () => pool.end(),
  };
}

/**
 * Empty every application table between tests (keeps the schema). TRUNCATE is much faster
 * than DELETE and resets in one statement; CASCADE follows foreign keys.
 * The table list is read from the catalog, so new tables are included automatically.
 */
export async function truncateAll(db: Db): Promise<void> {
  const result = await db.execute<{ tablename: string }>(
    sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
  );
  const tables = result.rows.map((r) => `"public"."${r.tablename}"`);
  if (tables.length > 0) {
    await db.execute(sql.raw(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`));
  }
}

/**
 * Sign in through the real login endpoint and return a ready-made Authorization header value.
 * Uses the fixture password of createOrgWithUsers.
 */
export async function signIn(
  app: ReturnType<IntegrationContext['app']>,
  email: string,
  password = 'correct horse battery staple',
): Promise<string> {
  const { default: request } = await import('supertest');
  const res = await request(app).post('/api/v1/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`sign-in failed for ${email}: ${res.status}`);
  return `Bearer ${(res.body as { accessToken: string }).accessToken}`;
}

let cachedHash: { password: string; hash: Promise<string> } | undefined;

/** Test fixture: an organization with one user per given role. Returns ids for assertions. */
export async function createOrgWithUsers(
  db: Db,
  orgCode: string,
  people: Array<{ email: string; role: Role; displayName?: string; isActive?: boolean }>,
  password = 'correct horse battery staple',
): Promise<{ orgId: string; userIds: Record<string, string> }> {
  if (cachedHash?.password !== password) cachedHash = { password, hash: hashPassword(password) };
  const passwordHash = await cachedHash.hash;

  const [org] = await db
    .insert(organizations)
    .values({ code: orgCode, name: `${orgCode} Org` })
    .returning({ id: organizations.id });
  if (!org) throw new Error('org insert failed');

  const userIds: Record<string, string> = {};
  for (const p of people) {
    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = lower(${p.email})`);
    let userId = existing[0]?.id;
    if (!userId) {
      const [u] = await db
        .insert(users)
        .values({
          email: p.email,
          displayName: p.displayName ?? p.email.split('@')[0] ?? p.email,
          passwordHash,
          isActive: p.isActive ?? true,
        })
        .returning({ id: users.id });
      userId = u?.id;
    }
    if (!userId) throw new Error('user insert failed');
    await db.insert(memberships).values({ orgId: org.id, userId, role: p.role });
    userIds[p.email] = userId;
  }
  return { orgId: org.id, userIds };
}
