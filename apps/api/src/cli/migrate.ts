import { runMigrations } from '../db/migrate.js';
import { databaseName, runCli } from './run-cli.js';

/**
 * pnpm db:migrate           (dev, via tsx)
 * pnpm db:migrate:prod      (production image: node dist/cli/migrate.js — Render pre-deploy)
 * Applies pending migrations from apps/api/drizzle. Safe to run any number of times.
 */
await runCli('db:migrate', async ({ config, logger, pool }) => {
  logger.info({ database: databaseName(config.DATABASE_URL) }, 'applying migrations');
  await runMigrations(pool, logger);
});
