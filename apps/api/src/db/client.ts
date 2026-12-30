import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import * as schema from './schema/index.js';

/**
 * Drizzle ORM on top of the shared pg Pool (src/db/pool.ts). Drizzle adds type-safe query
 * building; the pool still owns connections, timeouts and the statement_timeout.
 */
export type Db = NodePgDatabase<typeof schema>;

/** The handle inside `db.transaction(async (tx) => …)`. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Anything that can run a query: the pool-backed `Db` OR a transaction `Tx`.
 * Repositories accept a `DbExecutor`, so the SAME repository function works standalone or
 * as one step of a bigger transaction chosen by the service.
 */
export type DbExecutor = Db | Tx;

export function createDb(pool: pg.Pool): Db {
  return drizzle({ client: pool, schema });
}

/**
 * Run `fn` in one database transaction: every statement commits together, or (if `fn`
 * throws) none do. This is how a multi-step business operation (e.g. "rotate refresh
 * token", later "post receipt + write ledger + update balances") stays consistent.
 *
 * Isolation is PostgreSQL's default READ COMMITTED. Where two requests could race on the
 * same rows, repositories lock them with SELECT … FOR UPDATE (handbook 03 §7).
 *
 * Important: if `fn` throws, the transaction ROLLS BACK. A write that must persist even when
 * the request then fails (e.g. revoking a stolen token family) must be returned as a result
 * and the error thrown AFTER withTx resolves. See auth.service.ts `refresh`.
 */
export function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(fn);
}

export { schema };
