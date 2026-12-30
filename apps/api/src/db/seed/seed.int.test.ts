import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createDashboardService } from '../../modules/dashboard/dashboard.service.js';
import { silentLogger } from '../../test/helpers.js';
import {
  createIntegrationContext,
  TEST_DB_URL,
  truncateAll,
  type IntegrationContext,
} from '../../test/integration.js';
import {
  asnLines,
  asns,
  counts,
  inventoryBalances,
  inventoryTransactions,
  items,
  locations,
  orderLines,
  orders,
} from '../schema/index.js';
import { seedAsns } from './asn-seed.js';
import { seedBase } from './base-seed.js';
import { seedHistory } from './history-seed.js';
import { seedActorContext, seedMasterData } from './master-data-seed.js';
import { seedOrders } from './order-seed.js';
import { seedOpeningStock } from './opening-stock-seed.js';

describe.skipIf(!TEST_DB_URL)('demo seed (integration)', () => {
  let ctx: IntegrationContext;

  beforeAll(async () => {
    ctx = createIntegrationContext();
    await truncateAll(ctx.db);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('loads the demo CSVs through the import service, and a second run changes nothing', async () => {
    await seedBase(ctx.db, 'seed-test-password-123', silentLogger);
    const first = await seedMasterData(ctx.db, silentLogger);
    expect(first.every((r) => r.committed && r.errors.length === 0)).toBe(true);
    expect(first.map((r) => [r.resource, r.created])).toEqual([
      ['warehouses', 1],
      ['locations', 14],
      ['items', 3],
      ['partners', 2],
    ]);

    const [bin] = await ctx.db.select().from(locations).where(eq(locations.code, 'A-01-02'));
    expect(bin?.path).toBe('A/A-01/A-01-02');
    const [drill] = await ctx.db.select().from(items).where(eq(items.sku, 'SKU-100'));
    expect(drill?.homeLocationId).toBe(bin?.id);

    const second = await seedMasterData(ctx.db, silentLogger);
    expect(second.every((r) => r.created === 0 && r.updated === 0)).toBe(true);
  });

  it('posts opening stock once, through the ledger (SKU-100 stays empty for the demo)', async () => {
    expect(await seedOpeningStock(ctx.db, silentLogger)).toEqual({ posted: true, lines: 3 });
    const stock = await ctx.db
      .select({ code: locations.code, sku: items.sku, onHand: inventoryBalances.onHand })
      .from(inventoryBalances)
      .innerJoin(locations, eq(locations.id, inventoryBalances.locationId))
      .innerJoin(items, eq(items.id, inventoryBalances.itemId))
      .orderBy(locations.code);
    expect(stock).toEqual([
      { code: 'A-01-03', sku: 'SKU-200', onHand: 40 },
      { code: 'A-01-04', sku: 'SKU-200', onHand: 12 },
      { code: 'B-01-01', sku: 'SKU-300', onHand: 25 },
    ]);
    const ledger = await ctx.db.select().from(inventoryTransactions);
    expect(ledger).toHaveLength(3);
    expect(ledger.every((e) => e.reason === 'INITIAL_STOCK' && e.reference === 'SEED')).toBe(true);

    // Second run: stock is not "upserted" — it would double. Skipped instead.
    expect(await seedOpeningStock(ctx.db, silentLogger)).toEqual({ posted: false, lines: 0 });
    expect(await ctx.db.select().from(inventoryTransactions)).toHaveLength(3);
  });

  it('adds two weeks of demo history that leaves the demo stock as it was (Phase 9)', async () => {
    const result = await seedHistory(ctx.db, silentLogger);
    expect(result.counts).toEqual(['CC-0001', 'CC-0002']);
    // 5 receipts (RECEIPT + MOVE) + 12 shipments (PICK + SHIP) + 1 count variance = 35.
    expect(result.movements).toBe(35);

    // Ledger and balances still agree for every bin × item (the posting invariant).
    const sums = await ctx.db.execute<{ location_id: string; item_id: string; total: number }>(
      sql`SELECT location_id, item_id, sum(qty_delta)::int AS total
          FROM inventory_transactions GROUP BY location_id, item_id`,
    );
    const balances = await ctx.db.select().from(inventoryBalances);
    for (const row of sums.rows) {
      const b = balances.find((x) => x.locationId === row.location_id && x.itemId === row.item_id);
      expect(b?.onHand).toBe(row.total);
    }
    // The bins the history used are empty again; the demo's opening stock is untouched.
    const stock = await ctx.db
      .select({ code: locations.code, onHand: inventoryBalances.onHand })
      .from(inventoryBalances)
      .innerJoin(locations, eq(locations.id, inventoryBalances.locationId))
      .orderBy(locations.code);
    expect(stock.filter((s) => s.onHand > 0)).toEqual([
      { code: 'A-01-03', onHand: 40 },
      { code: 'A-01-04', onHand: 12 },
      { code: 'B-01-01', onHand: 25 },
    ]);
    const closed = await ctx.db.select({ status: counts.status }).from(counts);
    expect(closed.map((c) => c.status)).toEqual(['CLOSED', 'CLOSED']);

    // What the dashboard makes of it: 5 of 6 bins exact; nothing today.
    const actor = await seedActorContext(ctx.db, silentLogger);
    const d = await createDashboardService(ctx.db).summary(actor, {});
    expect(d.accuracy).toMatchObject({ binsCounted: 6, binsExact: 5, accuracyPct: 83.3 });
    expect(d.accuracy?.unitsAdjustedNet).toBe(-1);
    const busyDays = d.movements!.filter((m) => m.RECEIPT + m.PICK + m.SHIP + m.MOVE > 0);
    expect(busyDays.length).toBeGreaterThanOrEqual(8);
    expect(d.movements!.at(-1)).toMatchObject({ RECEIPT: 0, PICK: 0, SHIP: 0, MOVE: 0 });

    expect(await seedHistory(ctx.db, silentLogger)).toEqual({ movements: 0, counts: [] });
  });

  it('creates the demo ASN once, OPEN, through the inbound service', async () => {
    expect(await seedAsns(ctx.db, silentLogger)).toEqual({ created: ['ASN-1001'] });
    const [asn] = await ctx.db.select().from(asns);
    expect(asn).toMatchObject({ asnNumber: 'ASN-1001', status: 'OPEN', version: 1 });
    const lines = await ctx.db.select().from(asnLines);
    expect(lines.map((l) => l.expectedQty)).toEqual([10]);
    expect(await seedAsns(ctx.db, silentLogger)).toEqual({ created: [] });
  });

  it('creates the demo order once, OPEN, with nothing allocated', async () => {
    expect(await seedOrders(ctx.db, silentLogger)).toEqual({ created: ['SO-5001'] });
    const [order] = await ctx.db.select().from(orders);
    expect(order).toMatchObject({ orderNumber: 'SO-5001', status: 'OPEN', version: 1 });
    const lines = await ctx.db.select().from(orderLines);
    expect(lines.map((l) => l.orderedQty)).toEqual([2]);
    expect(await seedOrders(ctx.db, silentLogger)).toEqual({ created: [] });
  });
});
