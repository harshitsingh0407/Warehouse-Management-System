import { resetDatabase } from '../db/reset.js';
import { DEMO_ORG, seedBase } from '../db/seed/base-seed.js';
import { seedAsns } from '../db/seed/asn-seed.js';
import { openingStockDate, seedHistory } from '../db/seed/history-seed.js';
import { seedMasterData } from '../db/seed/master-data-seed.js';
import { seedOpeningStock } from '../db/seed/opening-stock-seed.js';
import { seedOrders } from '../db/seed/order-seed.js';
import { readSeedPassword } from '../db/seed/seed-password.js';
import { databaseName, runCli } from './run-cli.js';

/** Databases that are obviously disposable. Anything else needs --force. */
const DISPOSABLE = /_(dev|test|local)$/;

/**
 * pnpm db:reset [--force] [--no-history]
 * Drop everything, re-run all migrations, seed the demo data (with two weeks of demo history
 * for the dashboard unless --no-history). For a clean demo or after pulling migrations that
 * conflict with local experiments.
 *
 * Guard rails, because this deletes data:
 *  1. Never with NODE_ENV=production.
 *  2. Only databases named *_dev / *_test / *_local unless --force is passed.
 *  3. SEED_USER_PASSWORD is checked BEFORE dropping anything (no half-done reset).
 */
await runCli('db:reset', async ({ config, logger, pool, db, args }) => {
  const database = databaseName(config.DATABASE_URL);
  if (config.NODE_ENV === 'production') {
    throw new Error('db:reset refuses to run with NODE_ENV=production');
  }
  if (!DISPOSABLE.test(database) && !args.includes('--force')) {
    throw new Error(
      `database "${database}" doesn't look disposable (*_dev, *_test, *_local). ` +
        'Re-run with --force if you really mean it.',
    );
  }
  const password = readSeedPassword();

  logger.warn({ database }, 'resetting database');
  await resetDatabase(pool, logger);
  const result = await seedBase(db, password, logger);
  await seedMasterData(db, logger);
  const withHistory = !args.includes('--no-history');
  await seedOpeningStock(db, logger, withHistory ? { occurredAt: openingStockDate() } : {});
  if (withHistory) await seedHistory(db, logger);
  await seedAsns(db, logger);
  await seedOrders(db, logger);
  logger.info({ database, organization: DEMO_ORG.code, ...result }, 'database reset and seeded');
});
