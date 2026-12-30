import { DEMO_ORG, DEMO_USERS, seedBase } from '../db/seed/base-seed.js';
import { seedAsns } from '../db/seed/asn-seed.js';
import { openingStockDate, seedHistory } from '../db/seed/history-seed.js';
import { seedMasterData } from '../db/seed/master-data-seed.js';
import { seedOpeningStock } from '../db/seed/opening-stock-seed.js';
import { seedOrders } from '../db/seed/order-seed.js';
import { readSeedPassword } from '../db/seed/seed-password.js';
import { databaseName, runCli } from './run-cli.js';

/**
 * pnpm db:seed [--no-history] — add the demo organization, users, master data (warehouse,
 * locations, items, partners), opening stock, two weeks of demo history (Phase 9), the demo ASN
 * and the demo order if they're missing. Idempotent: safe to run again (opening stock and
 * history are posted only while the organization has no ledger entries; an existing ASN or
 * order is left as it is).
 */
await runCli('db:seed', async ({ config, logger, db, args }) => {
  const withHistory = !args.includes('--no-history');
  const result = await seedBase(db, readSeedPassword(), logger);
  await seedMasterData(db, logger);
  const opening = await seedOpeningStock(
    db,
    logger,
    withHistory ? { occurredAt: openingStockDate() } : {},
  );
  if (withHistory && opening.posted) await seedHistory(db, logger);
  await seedAsns(db, logger);
  await seedOrders(db, logger);
  logger.info(
    {
      database: databaseName(config.DATABASE_URL),
      organization: DEMO_ORG.code,
      ...result,
      users: DEMO_USERS.map((u) => `${u.email} (${u.role})`),
    },
    'seed complete — sign in with any user above and SEED_USER_PASSWORD',
  );
});
