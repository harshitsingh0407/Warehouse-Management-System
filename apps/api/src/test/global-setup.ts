import { existsSync } from 'node:fs';
import { pino } from 'pino';
import { createPool } from '../db/pool.js';
import { resetDatabase } from '../db/reset.js';
import { testConfig } from './helpers.js';

/**
 * Runs ONCE before the whole test run (vitest globalSetup). If a test database is configured,
 * wipe it and apply every migration, so integration tests always start from the exact schema
 * the migrations produce — which also proves the migrations themselves work.
 * Individual tests then clean rows with truncateAll() (fast) instead of re-migrating (slow).
 */
export default async function setup(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const url = process.env.DATABASE_URL_TEST;
  if (!url) return; // no test DB: *.int.test.ts files skip themselves

  const logger = pino({ level: 'silent' });
  const pool = createPool(testConfig(), logger, url);
  try {
    await resetDatabase(pool, logger);
  } finally {
    await pool.end();
  }
}
