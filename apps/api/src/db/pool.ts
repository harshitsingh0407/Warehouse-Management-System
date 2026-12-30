import pg from 'pg';
import type { Config } from '../config/env.js';
import type { Logger } from '../lib/logger.js';

/**
 * PostgreSQL connection pool. Opening a connection costs a TCP + TLS + auth handshake
 * (tens of ms), so the API keeps up to DB_POOL_MAX connections open and lends one to each
 * query/transaction. Drizzle ORM is layered on top of this pool in Phase 2.
 */
export function createPool(
  config: Pick<Config, 'DATABASE_URL' | 'DB_POOL_MAX' | 'DB_STATEMENT_TIMEOUT_MS'>,
  logger: Logger,
  connectionString: string = config.DATABASE_URL,
): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: config.DB_POOL_MAX,
    idleTimeoutMillis: 30_000, // close connections idle for 30 s
    connectionTimeoutMillis: 5_000, // fail fast if the DB is unreachable
    statement_timeout: config.DB_STATEMENT_TIMEOUT_MS, // kill runaway queries server-side
    application_name: 'wms-api', // visible in pg_stat_activity / pgAdmin
  });

  // An idle client can error (DB restarted, network blip). Without this listener Node would
  // crash the process with an unhandled 'error' event. The pool discards the broken client.
  pool.on('error', (err) => {
    logger.error({ err }, 'postgres idle client error');
  });

  return pool;
}

/** Cheapest possible round trip: proves we can connect, authenticate and run a query. */
export async function pingDatabase(pool: pg.Pool): Promise<void> {
  await pool.query('SELECT 1');
}
