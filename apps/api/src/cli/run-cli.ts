import type pg from 'pg';
import { ConfigError, loadDbConfig, type DbConfig } from '../config/env.js';
import { createDb, type Db } from '../db/client.js';
import { createPool } from '../db/pool.js';
import { createLogger, type Logger } from '../lib/logger.js';

export interface CliContext {
  config: DbConfig;
  logger: Logger;
  pool: pg.Pool;
  db: Db;
  args: string[];
}

/**
 * Shared harness for database CLI scripts (migrate / seed / reset):
 * load config → create logger + pool → run → ALWAYS close the pool → exit code 0 or 1.
 * We set process.exitCode instead of calling process.exit(), so buffered log lines are
 * flushed before Node exits on its own.
 */
export async function runCli(name: string, fn: (ctx: CliContext) => Promise<void>): Promise<void> {
  let config: DbConfig;
  try {
    config = loadDbConfig();
  } catch (err) {
    process.stderr.write(`${err instanceof ConfigError ? err.message : String(err)}\n`);
    process.exitCode = 1;
    return;
  }

  const logger = createLogger(config).child({ cli: name });
  const pool = createPool(config, logger);
  try {
    await fn({ config, logger, pool, db: createDb(pool), args: process.argv.slice(2) });
    logger.info(`${name} finished`);
  } catch (err) {
    logger.error({ err }, `${name} failed`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

/** Database name from a connection string, for log lines and safety checks (no password). */
export function databaseName(connectionString: string): string {
  return new URL(connectionString).pathname.replace(/^\//, '');
}
