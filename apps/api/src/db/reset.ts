import type pg from 'pg';
import type { Logger } from '../lib/logger.js';
import { runMigrations } from './migrate.js';

/**
 * Wipe the database back to empty and re-apply every migration.
 * DESTRUCTIVE: used by `pnpm db:reset` (dev) and by the test suite (wms_test).
 *
 * DROP SCHEMA public CASCADE removes every table, view, function and trigger we created;
 * the `drizzle` schema holds the "which migrations ran" bookkeeping and is dropped too, so
 * migrations start again from 0000. Works because wms_app owns its database.
 */
export async function resetDatabase(pool: pg.Pool, logger: Logger): Promise<void> {
  logger.warn('dropping all objects in schemas public and drizzle');
  await pool.query(`
    DROP SCHEMA IF EXISTS drizzle CASCADE;
    DROP SCHEMA IF EXISTS public CASCADE;
    CREATE SCHEMA public;
  `);
  await runMigrations(pool, logger);
}
