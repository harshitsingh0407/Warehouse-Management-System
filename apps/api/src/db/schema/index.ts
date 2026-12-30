/**
 * The complete database schema, in TypeScript. Two consumers:
 *  1. drizzle-kit reads it to GENERATE SQL migration files (`pnpm db:generate`), by diffing
 *     this code against the previous migration snapshot.
 *  2. Drizzle ORM uses it at runtime for type-safe queries: a renamed column is a compile
 *     error everywhere it's used, not a runtime "column does not exist".
 * Each feature phase adds its own file here.
 */
export * from './counts.js';
export * from './identity.js';
export * from './inbound.js';
export * from './inventory.js';
export * from './master-data.js';
export * from './outbound.js';
export * from './platform.js';
export * from './tasks.js';
