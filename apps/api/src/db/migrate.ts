import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';
import type { Logger } from '../lib/logger.js';
import { createDb } from './client.js';

/**
 * apps/api/drizzle — resolved relative to THIS file so it works from both
 * src/db/migrate.ts (tsx, dev) and dist/db/migrate.js (node, production image).
 */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** Arbitrary constant: the id of the PostgreSQL advisory lock that serialises migrations. */
const MIGRATION_LOCK_ID = 727_100_001;

/**
 * Apply every migration in ./drizzle that hasn't been applied yet, in order. Applied
 * migrations are recorded in the `drizzle.__drizzle_migrations` table, so running this again
 * is a no-op ("idempotent").
 *
 * Concurrency: if two API instances deploy at once, both may try to migrate. A session-level
 * advisory lock makes the second one wait until the first finishes, then it sees nothing to do.
 */
export async function runMigrations(pool: pg.Pool, logger: Logger): Promise<void> {
  const client = await pool.connect();
  try {
    logger.info({ folder: MIGRATIONS_FOLDER }, 'acquiring migration lock');
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    try {
      const started = Date.now();
      await migrate(createDb(pool), { migrationsFolder: MIGRATIONS_FOLDER });
      logger.info({ durationMs: Date.now() - started }, 'migrations up to date');
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
    }
  } finally {
    client.release();
  }
}
