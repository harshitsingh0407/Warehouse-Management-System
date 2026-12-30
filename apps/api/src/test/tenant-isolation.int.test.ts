import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedAsns } from '../db/seed/asn-seed.js';
import { seedBase } from '../db/seed/base-seed.js';
import { seedHistory } from '../db/seed/history-seed.js';
import { seedMasterData } from '../db/seed/master-data-seed.js';
import { seedOpeningStock } from '../db/seed/opening-stock-seed.js';
import { seedOrders } from '../db/seed/order-seed.js';
import { silentLogger } from './helpers.js';
import {
  createIntegrationContext,
  createOrgWithUsers,
  signIn,
  TEST_DB_URL,
  truncateAll,
  type IntegrationContext,
} from './integration.js';

/**
 * Tenant-isolation sweep (Phase 10). Organization A is the full demo (seed + history). An ADMIN
 * of organization B, holding every permission, tries every endpoint that takes a record id with
 * A's ids, and a few create/move requests that point at A's records in the body.
 *
 * Expected: 404 for ids (never 403: "exists but not yours" would leak that it exists), 4xx for
 * body references, and A's data byte-for-byte unchanged afterwards.
 */

type Ids = Record<
  'warehouse' | 'location' | 'dock' | 'item' | 'partner' | 'asn' | 'order' | 'task' | 'count',
  string
>;

/** Endpoint template → body. `:id` is replaced with A's record of the matching kind. */
function cases(ids: Ids): Array<{ method: 'get' | 'post' | 'patch'; path: string; body?: object }> {
  const v1 = { version: 1 };
  return [
    { method: 'get', path: `/warehouses/${ids.warehouse}` },
    { method: 'patch', path: `/warehouses/${ids.warehouse}`, body: { ...v1, name: 'Hacked' } },
    { method: 'get', path: `/locations/${ids.location}` },
    { method: 'patch', path: `/locations/${ids.location}`, body: { ...v1, name: 'Hacked' } },
    { method: 'get', path: `/items/${ids.item}` },
    { method: 'patch', path: `/items/${ids.item}`, body: { ...v1, name: 'Hacked' } },
    { method: 'get', path: `/partners/${ids.partner}` },
    { method: 'patch', path: `/partners/${ids.partner}`, body: { ...v1, name: 'Hacked' } },
    { method: 'get', path: `/asns/${ids.asn}` },
    { method: 'get', path: `/asns/${ids.asn}/discrepancies` },
    { method: 'patch', path: `/asns/${ids.asn}`, body: { ...v1, notes: 'Hacked' } },
    { method: 'post', path: `/asns/${ids.asn}/cancel`, body: v1 },
    {
      method: 'post',
      path: `/asns/${ids.asn}/check-in`,
      body: { carrier: 'X', dockLocationId: ids.dock },
    },
    { method: 'post', path: `/asns/${ids.asn}/receipts`, body: { itemId: ids.item, qty: 1 } },
    { method: 'post', path: `/asns/${ids.asn}/receipts/${randomUUID()}/void`, body: {} },
    { method: 'post', path: `/asns/${ids.asn}/complete`, body: {} },
    { method: 'get', path: `/orders/${ids.order}` },
    { method: 'get', path: `/orders/${ids.order}/packing-slip` },
    { method: 'patch', path: `/orders/${ids.order}`, body: { ...v1, notes: 'Hacked' } },
    { method: 'post', path: `/orders/${ids.order}/allocate`, body: {} },
    { method: 'post', path: `/orders/${ids.order}/release`, body: {} },
    { method: 'post', path: `/orders/${ids.order}/cancel`, body: v1 },
    { method: 'post', path: `/orders/${ids.order}/ship`, body: { carrier: 'X' } },
    { method: 'get', path: `/tasks/${ids.task}` },
    { method: 'post', path: `/tasks/${ids.task}/claim`, body: {} },
    { method: 'post', path: `/tasks/${ids.task}/release`, body: {} },
    {
      method: 'post',
      path: `/tasks/${ids.task}/complete`,
      body: { scannedLocationId: ids.location, lines: [] },
    },
    { method: 'get', path: `/counts/${ids.count}` },
    {
      method: 'post',
      path: `/counts/${ids.count}/recount`,
      body: { ...v1, locationIds: [ids.location] },
    },
    { method: 'post', path: `/counts/${ids.count}/approve`, body: v1 },
    { method: 'post', path: `/counts/${ids.count}/cancel`, body: v1 },
  ];
}

/** Row count + newest change per tenant table: any write by B into A's data changes this. */
async function fingerprint(ctx: IntegrationContext, orgId: string): Promise<string> {
  const tables = await ctx.db.execute<{ table_name: string; has_updated: boolean }>(
    sql`SELECT c.table_name,
               bool_or(c2.column_name = 'updated_at') AS has_updated
          FROM information_schema.columns c
          JOIN information_schema.columns c2
            ON c2.table_schema = c.table_schema AND c2.table_name = c.table_name
         WHERE c.table_schema = 'public' AND c.column_name = 'org_id'
         GROUP BY c.table_name ORDER BY c.table_name`,
  );
  const parts: string[] = [];
  for (const t of tables.rows) {
    const newest = t.has_updated ? 'max(updated_at)::text' : `''`;
    const r = await ctx.db.execute<{ n: number; newest: string | null }>(
      sql.raw(
        `SELECT count(*)::int AS n, ${newest} AS newest FROM "${t.table_name}" WHERE org_id = '${orgId}'`,
      ),
    );
    parts.push(`${t.table_name}:${r.rows[0]?.n}:${r.rows[0]?.newest ?? ''}`);
  }
  return parts.join('|');
}

describe.skipIf(!TEST_DB_URL)('tenant isolation sweep', () => {
  let ctx: IntegrationContext;
  let app: ReturnType<IntegrationContext['app']>;
  let ids: Ids;
  let orgA: string;
  let tokenB: string;

  beforeAll(async () => {
    ctx = createIntegrationContext();
    await truncateAll(ctx.db);
    await seedBase(ctx.db, 'seed-test-password-123', silentLogger);
    await seedMasterData(ctx.db, silentLogger);
    await seedOpeningStock(ctx.db, silentLogger);
    await seedHistory(ctx.db, silentLogger);
    await seedAsns(ctx.db, silentLogger);
    await seedOrders(ctx.db, silentLogger);
    await createOrgWithUsers(ctx.db, 'EVIL', [
      { email: 'mallory@evil.example.com', role: 'admin' },
    ]);

    const first = async (query: ReturnType<typeof sql>) => {
      const r = await ctx.db.execute<{ id: string }>(query);
      const id = r.rows[0]?.id;
      if (!id) throw new Error('fixture row missing');
      return id;
    };
    orgA = await first(sql`SELECT id FROM organizations WHERE code = 'ACME'`);
    ids = {
      warehouse: await first(sql`SELECT id FROM warehouses WHERE org_id = ${orgA} LIMIT 1`),
      location: await first(
        sql`SELECT id FROM locations WHERE org_id = ${orgA} AND code = 'A-01-03'`,
      ),
      dock: await first(sql`SELECT id FROM locations WHERE org_id = ${orgA} AND code = 'DOCK-01'`),
      item: await first(sql`SELECT id FROM items WHERE org_id = ${orgA} LIMIT 1`),
      partner: await first(sql`SELECT id FROM partners WHERE org_id = ${orgA} LIMIT 1`),
      asn: await first(sql`SELECT id FROM asns WHERE org_id = ${orgA} LIMIT 1`),
      order: await first(sql`SELECT id FROM orders WHERE org_id = ${orgA} LIMIT 1`),
      task: await first(sql`SELECT id FROM tasks WHERE org_id = ${orgA} LIMIT 1`),
      count: await first(sql`SELECT id FROM counts WHERE org_id = ${orgA} LIMIT 1`),
    };
    app = ctx.app();
    tokenB = await signIn(app, 'mallory@evil.example.com');
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it("every id endpoint answers 404 for another organization's record, and changes nothing", async () => {
    const before = await fingerprint(ctx, orgA);
    const wrong: string[] = [];
    for (const c of cases(ids)) {
      let req = request(app)[c.method](`/api/v1${c.path}`).set('Authorization', tokenB);
      if (c.method !== 'get') req = req.set('Idempotency-Key', randomUUID()).send(c.body ?? {});
      const res = await req;
      // ROUTE_NOT_FOUND would mean a typo in this test, not isolation: insist on a record 404.
      if (res.status !== 404 || res.body.code === 'ROUTE_NOT_FOUND') {
        wrong.push(
          `${c.method.toUpperCase()} ${c.path} → ${res.status} ${JSON.stringify(res.body)}`,
        );
      }
    }
    expect(wrong).toEqual([]);
    expect(await fingerprint(ctx, orgA)).toBe(before);
  });

  it("requests that point at another organization's records in the body are refused", async () => {
    const before = await fingerprint(ctx, orgA);
    const post = (path: string, body: object) =>
      request(app)
        .post(`/api/v1${path}`)
        .set('Authorization', tokenB)
        .set('Idempotency-Key', randomUUID())
        .send(body);

    const move = await post('/inventory/moves', {
      itemId: ids.item,
      fromLocationId: ids.location,
      toLocationId: ids.dock,
      qty: 1,
    });
    const adjust = await post('/inventory/adjustments', {
      itemId: ids.item,
      locationId: ids.location,
      qty: -1,
      reason: 'DAMAGED',
    });
    const count = await post('/counts', {
      warehouseId: ids.warehouse,
      locationIds: [ids.location],
    });
    const balances = await request(app)
      .get(`/api/v1/inventory/balances?warehouseId=${ids.warehouse}`)
      .set('Authorization', tokenB);
    const dashboard = await request(app)
      .get(`/api/v1/dashboard?warehouseId=${ids.warehouse}`)
      .set('Authorization', tokenB);

    for (const res of [move, adjust, count]) {
      expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
    // A list filtered by someone else's warehouse is simply empty (or 404), never their rows.
    expect([200, 404]).toContain(balances.status);
    if (balances.status === 200) expect(balances.body.data).toEqual([]);
    expect(dashboard.status).toBe(404);
    expect(await fingerprint(ctx, orgA)).toBe(before);
  });
});
