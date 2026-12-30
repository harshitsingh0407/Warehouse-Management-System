import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { DASHBOARD_MOVEMENT_DAYS, permissionsForRole } from '@wms/shared';
import { organizations, warehouses } from '../db/schema/index.js';
import { newId } from '../lib/ids.js';
import type { RequestContext } from '../lib/request-context.js';
import {
  accuracySummary,
  dayWindows,
  inboundSummary,
  movementsByDay,
  movementsByDayQuery,
  outboundSummary,
  stockSummary,
  stockSummaryQuery,
  workSummary,
} from '../modules/dashboard/dashboard.repository.js';
import { createDashboardService } from '../modules/dashboard/dashboard.service.js';
import { databaseName, runCli } from './run-cli.js';

/** Databases that are obviously disposable (same rule as db:reset). */
const DISPOSABLE = /_(dev|test|local)$/;
const ORG_CODE = 'VOLUME';
const BINS = 5_000;
const ITEMS = 500;
const LEDGER_ROWS = 200_000;
const DAYS = 90;

/**
 * pnpm db:seed:volume — MEASURE the dashboard on a realistic amount of data (Phase 9).
 *
 * Creates a separate organization "VOLUME" (no users: it is never shown in the app) with one
 * warehouse, 5,000 bins, 500 items and 200,000 ledger rows spread over 90 days, then:
 *   1. builds the dashboard 5 times and logs how long it took (min and median),
 *   2. times each section's query on its own (which one is the expensive one?), and
 *   3. prints EXPLAIN (ANALYZE, BUFFERS) of the movements-chart query, so you can SEE which
 *      index PostgreSQL uses and how many rows it really reads (handbook 03 §17, 11).
 *
 * Synthetic data, inserted in bulk with SQL (generate_series) instead of postMovement(): going
 * through the posting code 200,000 times would take minutes and prove nothing new. The rows
 * are still consistent: balances are computed FROM the ledger (SUM per bin × item), and every
 * quantity is positive so no balance is ever negative. Random numbers are seeded (setseed) so
 * two runs produce the same data.
 *
 * Guard rails: never with NODE_ENV=production, only on *_dev / *_test / *_local databases, and
 * refuses if VOLUME already exists (the ledger is append-only, so it can't be deleted row by
 * row — `pnpm db:reset` gives a clean database).
 */
await runCli('db:seed:volume', async ({ config, logger, db, pool }) => {
  const database = databaseName(config.DATABASE_URL);
  if (config.NODE_ENV === 'production')
    throw new Error('db:seed:volume refuses to run in production');
  if (!DISPOSABLE.test(database)) {
    throw new Error(`database "${database}" doesn't look disposable (*_dev, *_test, *_local)`);
  }

  const started = Date.now();
  const { orgId, warehouseId } = await db.transaction(async (tx) => {
    // Bulk statements take longer than the API's 15 s safety limit; raise it for this
    // transaction only (SET LOCAL ends with the transaction).
    await tx.execute(sql`SET LOCAL statement_timeout = '10min'`);

    const [org] = await tx
      .insert(organizations)
      .values({ code: ORG_CODE, name: 'Volume test (synthetic)' })
      .onConflictDoNothing()
      .returning({ id: organizations.id });
    if (!org) throw new Error('organization VOLUME already exists: run `pnpm db:reset` first');
    const [wh] = await tx
      .insert(warehouses)
      .values({ orgId: org.id, code: 'BIG', name: 'Big synthetic warehouse', timezone: 'UTC' })
      .returning({ id: warehouses.id });
    if (!wh) throw new Error('warehouse insert failed');

    await tx.execute(sql`SELECT setseed(0.42)`);
    await tx.execute(sql`
      INSERT INTO locations (id, org_id, warehouse_id, code, kind, type, path)
      SELECT gen_random_uuid(), ${org.id}, ${wh.id}, 'V-' || lpad(g::text, 5, '0'), 'BIN', 'STORAGE',
             'V-' || lpad(g::text, 5, '0')
      FROM generate_series(1, ${BINS}::int) AS g`);
    await tx.execute(sql`
      INSERT INTO items (id, org_id, sku, name)
      SELECT gen_random_uuid(), ${org.id}, 'VOL-' || lpad(g::text, 4, '0'), 'Synthetic item ' || g
      FROM generate_series(1, ${ITEMS}::int) AS g`);

    // Numbered copies of the bins and items, so a random number can pick one with a join.
    await tx.execute(sql`
      CREATE TEMP TABLE vol_bins ON COMMIT DROP AS
      SELECT row_number() OVER (ORDER BY code)::int AS n, id FROM locations WHERE org_id = ${org.id}`);
    await tx.execute(sql`
      CREATE TEMP TABLE vol_items ON COMMIT DROP AS
      SELECT row_number() OVER (ORDER BY sku)::int AS n, id FROM items WHERE org_id = ${org.id}`);

    // The ledger: random bin, item, type, quantity and time. balance_after is the running sum
    // per bin × item in time order — exactly what postMovement() would have written.
    await tx.execute(sql`
      INSERT INTO inventory_transactions
        (id, org_id, movement_id, type, location_id, item_id, qty_delta, balance_after, reference, note, created_at)
      SELECT gen_random_uuid(), ${org.id}, gen_random_uuid(), r.type, b.id, i.id, r.qty,
             sum(r.qty) OVER (PARTITION BY b.id, i.id ORDER BY r.at, r.g),
             'VOLUME', 'Synthetic volume data', r.at
      FROM (
        SELECT g,
               1 + floor(random() * ${BINS})::int                       AS bn,
               1 + floor(random() * ${ITEMS})::int                      AS inn,
               1 + floor(random() * 20)::int                            AS qty,
               (ARRAY['RECEIPT', 'MOVE', 'PICK'])[1 + floor(random() * 3)::int] AS type,
               now() - random() * make_interval(days => ${DAYS}::int)   AS at
        FROM generate_series(1, ${LEDGER_ROWS}::int) AS g
      ) AS r
      JOIN vol_bins b ON b.n = r.bn
      JOIN vol_items i ON i.n = r.inn`);
    await tx.execute(sql`
      INSERT INTO inventory_balances (id, org_id, location_id, item_id, on_hand)
      SELECT gen_random_uuid(), ${org.id}, location_id, item_id, sum(qty_delta)
      FROM inventory_transactions WHERE org_id = ${org.id}
      GROUP BY location_id, item_id`);
    return { orgId: org.id, warehouseId: wh.id };
  });
  // Fresh statistics, so the planner knows the tables just grew (autovacuum would do it later).
  await db.execute(sql`ANALYZE locations, items, inventory_transactions, inventory_balances`);
  logger.info(
    { bins: BINS, items: ITEMS, ledgerRows: LEDGER_ROWS, seconds: (Date.now() - started) / 1000 },
    'volume data created',
  );

  // ---- 1. Time the whole dashboard (5 runs: the first one warms the caches)
  const ctx: RequestContext = {
    requestId: 'db-seed-volume',
    ip: undefined,
    userAgent: 'db:seed:volume',
    log: logger,
    auth: {
      userId: newId(),
      orgId,
      role: 'admin',
      sessionId: 'db-seed-volume',
      permissions: permissionsForRole('admin'),
    },
  };
  const service = createDashboardService(db);
  const timings: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    await service.summary(ctx, { warehouseId });
    timings.push(Math.round(performance.now() - t0));
  }
  const sorted = [...timings].sort((a, b) => a - b);
  logger.info(
    { runsMs: timings, minMs: sorted[0], medianMs: sorted[2] },
    'dashboard timing on 200,000 ledger rows',
  );

  // ---- 2. Which section costs what? (each repository query alone, best of 3)
  const w = await dayWindows(db, new Date(), 'UTC', {
    movement: DASHBOARD_MOVEMENT_DAYS,
    damage: 7,
    accuracy: 30,
    staleHours: 4,
  });
  const { movementStart } = w;
  const sections: Record<string, () => Promise<unknown>> = {
    stock: () => stockSummary(db, orgId, warehouseId),
    accuracy: () => accuracySummary(db, orgId, warehouseId, w.accuracyStart),
    work: () => workSummary(db, orgId, warehouseId, ['PUTAWAY', 'PICK', 'COUNT'], w.staleBefore),
    inbound: () => inboundSummary(db, orgId, warehouseId, w),
    outbound: () => outboundSummary(db, orgId, warehouseId, w),
    movements: () => movementsByDay(db, orgId, warehouseId, 'UTC', w.movementStart),
  };
  const perSection: Record<string, number> = {};
  for (const [name, run] of Object.entries(sections)) {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      await run();
      best = Math.min(best, performance.now() - t0);
    }
    perSection[name] = Math.round(best);
  }
  logger.info({ bestOf3Ms: perSection }, 'dashboard sections, one query each');

  // ---- 3. Show the plan of the movements-chart query
  const explain = async (title: string, query: SQL) => {
    const q = new PgDialect().sqlToQuery(query);
    const plan = await pool.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN (ANALYZE, BUFFERS) ${q.sql}`,
      q.params,
    );
    process.stdout.write(
      `\nEXPLAIN ANALYZE — ${title}:\n${plan.rows.map((r) => r['QUERY PLAN']).join('\n')}\n`,
    );
  };
  await explain(
    `movements chart, last ${DASHBOARD_MOVEMENT_DAYS} days`,
    movementsByDayQuery(orgId, warehouseId, 'UTC', new Date(movementStart)),
  );
  await explain('stock tiles', stockSummaryQuery(orgId, warehouseId));
  process.stdout.write('\n');
});
