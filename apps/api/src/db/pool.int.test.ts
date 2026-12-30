import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { normalizeError } from '../middleware/error-handler.js';
import { buildTestApp, silentLogger, testConfig } from '../test/helpers.js';
import { createDb } from './client.js';
import { createPool, pingDatabase } from './pool.js';

/**
 * Integration test against a REAL PostgreSQL (wms_test). Runs when DATABASE_URL_TEST is set:
 * locally from apps/api/.env, in CI from the Postgres service container. Skipped otherwise.
 */
const url = process.env.DATABASE_URL_TEST;

describe.skipIf(!url)('PostgreSQL integration (DATABASE_URL_TEST)', () => {
  let pool: pg.Pool;

  afterAll(async () => {
    await pool?.end();
  });

  it('connects and runs a query', async () => {
    pool = createPool(testConfig(), silentLogger, url);
    await expect(pingDatabase(pool)).resolves.toBeUndefined();

    // SHOW returns a column named after the setting itself: `server_version`.
    const { rows } = await pool.query<{ server_version: string }>('SHOW server_version');
    expect(rows[0]?.server_version).toMatch(/^16\./); // same major everywhere (ADR-0003)
  });

  it('a real statement timeout becomes 503 DATABASE_TIMEOUT (Phase 10)', async () => {
    const db = createDb(pool);
    const caught = await db
      .transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = 50`);
        await tx.execute(sql`SELECT pg_sleep(1)`);
      })
      .catch((err: unknown) => err);
    const error = normalizeError(caught);
    expect(error.status).toBe(503);
    expect(error.code).toBe('DATABASE_TIMEOUT');
  });

  it('a database that refuses connections becomes 503 SERVICE_UNAVAILABLE (Phase 10)', async () => {
    // Port 1 on localhost: nothing listens there, the OS refuses at once.
    const dead = createPool(testConfig(), silentLogger, 'postgres://nobody:x@127.0.0.1:1/none');
    const caught = await dead.query('SELECT 1').catch((err: unknown) => err);
    await dead.end();
    const error = normalizeError(caught);
    expect(error.status).toBe(503);
    expect(error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('/health/ready is 200 against the real database', async () => {
    const app = buildTestApp({ pingDatabase: () => pingDatabase(pool) });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.checks.database.status).toBe('up');
  });
});
