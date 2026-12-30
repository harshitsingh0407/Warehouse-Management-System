import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq, sql } from 'drizzle-orm';
import {
  BalanceListResponseSchema,
  LedgerListResponseSchema,
  LocationSchema,
  MovementResultSchema,
  ProblemDetailsSchema,
  ReconcileReportSchema,
  WarehouseSchema,
} from '@wms/shared';
import { idempotencyKeys, inventoryBalances } from '../../db/schema/index.js';
import { newId } from '../../lib/ids.js';
import {
  createIntegrationContext,
  createOrgWithUsers,
  signIn,
  TEST_DB_URL,
  truncateAll,
  type IntegrationContext,
} from '../../test/integration.js';

/**
 * Inventory end to end on the real wms_test database: permissions, validation, the posting
 * rules, idempotency, the append-only ledger, master-data guards, and — most important —
 * correctness under concurrent requests.
 */
describe.skipIf(!TEST_DB_URL)('inventory (integration)', () => {
  let ctx: IntegrationContext;
  let app: ReturnType<IntegrationContext['app']>;
  let orgId: string;
  const auth: Record<'admin' | 'manager' | 'operator' | 'viewer' | 'other', string> = {
    admin: '',
    manager: '',
    operator: '',
    viewer: '',
    other: '',
  };
  /** Ids of the fixture layout, filled in beforeEach. */
  const ids = {
    zoneA: '',
    binA1: '',
    binA2: '',
    binB1: '', // second warehouse
    sku1: '',
    sku2: '',
    otherBin: '', // GLOBEX tenant
  };

  beforeAll(() => {
    ctx = createIntegrationContext();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const post = (
    path: string,
    body: object,
    who: string = auth.admin,
    key: string | null = newId(),
  ) => {
    const req = request(app).post(`/api/v1${path}`).set('Authorization', who);
    if (key) req.set('Idempotency-Key', key);
    return req.send(body);
  };
  const patch = (path: string, body: object, who: string = auth.admin) =>
    request(app).patch(`/api/v1${path}`).set('Authorization', who).send(body);
  const get = (path: string, who: string = auth.admin) =>
    request(app).get(`/api/v1${path}`).set('Authorization', who);

  async function make<T>(path: string, body: object, who = auth.admin, parse: (b: unknown) => T) {
    const res = await post(path, body, who, null);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return parse(res.body);
  }
  const warehouse = (code: string, who = auth.admin) =>
    make('/warehouses', { code, name: code }, who, (b) => WarehouseSchema.parse(b));
  const location = (body: object, who = auth.admin) =>
    make('/locations', body, who, (b) => LocationSchema.parse(b));
  const item = (sku: string, who = auth.admin) =>
    make('/items', { sku, name: `${sku} name` }, who, (b) => b as { id: string; version: number });

  const adjust = (
    body: { locationId: string; itemId: string; qtyDelta: number; reason?: string },
    who = auth.admin,
    key: string | null = newId(),
  ) => post('/inventory/adjustments', { reason: 'FOUND', ...body }, who, key);
  const move = (
    body: { fromLocationId: string; toLocationId: string; itemId: string; qty: number },
    who = auth.admin,
    key: string | null = newId(),
  ) => post('/inventory/moves', body, who, key);

  async function onHand(locationId: string, itemId: string): Promise<number> {
    const [row] = await ctx.db
      .select({ onHand: inventoryBalances.onHand })
      .from(inventoryBalances)
      .where(
        and(eq(inventoryBalances.locationId, locationId), eq(inventoryBalances.itemId, itemId)),
      );
    return row?.onHand ?? 0;
  }

  async function reconcileOk() {
    const res = await get('/inventory/reconcile');
    expect(res.status).toBe(200);
    return ReconcileReportSchema.parse(res.body);
  }

  beforeEach(async () => {
    app = ctx.app();
    await truncateAll(ctx.db);
    ({ orgId } = await createOrgWithUsers(ctx.db, 'ACME', [
      { email: 'admin@acme.test', role: 'admin' },
      { email: 'manager@acme.test', role: 'manager' },
      { email: 'operator@acme.test', role: 'operator' },
      { email: 'viewer@acme.test', role: 'viewer' },
    ]));
    await createOrgWithUsers(ctx.db, 'GLOBEX', [{ email: 'admin@globex.test', role: 'admin' }]);
    [auth.admin, auth.manager, auth.operator, auth.viewer, auth.other] = await Promise.all([
      signIn(app, 'admin@acme.test'),
      signIn(app, 'manager@acme.test'),
      signIn(app, 'operator@acme.test'),
      signIn(app, 'viewer@acme.test'),
      signIn(app, 'admin@globex.test'),
    ]);

    const main = await warehouse('MAIN');
    const second = await warehouse('SECOND');
    const zoneA = await location({
      warehouseId: main.id,
      code: 'A',
      kind: 'ZONE',
      type: 'STORAGE',
    });
    ids.zoneA = zoneA.id;
    ids.binA1 = (
      await location({
        warehouseId: main.id,
        parentId: zoneA.id,
        code: 'A-01',
        kind: 'BIN',
        type: 'STORAGE',
      })
    ).id;
    ids.binA2 = (
      await location({
        warehouseId: main.id,
        parentId: zoneA.id,
        code: 'A-02',
        kind: 'BIN',
        type: 'STORAGE',
      })
    ).id;
    ids.binB1 = (
      await location({ warehouseId: second.id, code: 'B-01', kind: 'BIN', type: 'STORAGE' })
    ).id;
    ids.sku1 = (await item('SKU-1')).id;
    ids.sku2 = (await item('SKU-2')).id;
    const otherWh = await warehouse('MAIN', auth.other);
    ids.otherBin = (
      await location(
        { warehouseId: otherWh.id, code: 'X-01', kind: 'BIN', type: 'STORAGE' },
        auth.other,
      )
    ).id;
  });

  describe('adjustments and moves', () => {
    it('adjusts stock in, records who/why in the ledger, and shows it in balances', async () => {
      const res = await adjust({
        locationId: ids.binA1,
        itemId: ids.sku1,
        qtyDelta: 10,
        reason: 'INITIAL_STOCK',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const result = MovementResultSchema.parse(res.body);
      expect(result.type).toBe('ADJUSTMENT');
      expect(result.entries).toHaveLength(1);
      expect(result.entries[0]).toMatchObject({
        locationCode: 'A-01',
        sku: 'SKU-1',
        qtyDelta: 10,
        balanceAfter: 10,
        reason: 'INITIAL_STOCK',
        userName: 'admin',
        warehouseCode: 'MAIN',
      });

      const balances = BalanceListResponseSchema.parse((await get('/inventory/balances')).body);
      expect(balances.data).toHaveLength(1);
      expect(balances.data[0]).toMatchObject({
        locationCode: 'A-01',
        locationPath: 'A/A-01',
        sku: 'SKU-1',
        onHand: 10,
        allocated: 0,
        available: 10,
      });
    });

    it('moves stock as two ledger entries sharing one movement id', async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 10 });
      const res = await move({
        fromLocationId: ids.binA1,
        toLocationId: ids.binA2,
        itemId: ids.sku1,
        qty: 4,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const result = MovementResultSchema.parse(res.body);
      expect(result.entries.map((e) => [e.locationCode, e.qtyDelta, e.balanceAfter])).toEqual([
        ['A-01', -4, 6],
        ['A-02', 4, 4],
      ]);
      expect(new Set(result.entries.map((e) => e.movementId)).size).toBe(1);
      expect(await onHand(ids.binA1, ids.sku1)).toBe(6);
      expect(await onHand(ids.binA2, ids.sku1)).toBe(4);

      const byMovement = LedgerListResponseSchema.parse(
        (await get(`/inventory/transactions?movementId=${result.movementId}`)).body,
      );
      expect(byMovement.data).toHaveLength(2);
      expect((await reconcileOk()).ok).toBe(true);
    });

    it('refuses to take stock below zero, and changes nothing', async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 6 });
      const res = await move({
        fromLocationId: ids.binA1,
        toLocationId: ids.binA2,
        itemId: ids.sku1,
        qty: 7,
      });
      expect(res.status).toBe(422);
      const problem = ProblemDetailsSchema.parse(res.body);
      expect(problem.code).toBe('INSUFFICIENT_STOCK');
      expect(problem.detail).toBe("Only 6 SKU-1 in A-01; can't remove 7.");
      expect(problem.errors?.[0]?.path).toBe('body.qty');
      expect(await onHand(ids.binA1, ids.sku1)).toBe(6);
      expect(await onHand(ids.binA2, ids.sku1)).toBe(0);

      const neg = await adjust({
        locationId: ids.binA2,
        itemId: ids.sku2,
        qtyDelta: -1,
        reason: 'LOST',
      });
      expect(neg.status).toBe(422);
      expect(neg.body.errors[0].path).toBe('body.qtyDelta');
    });

    it('never removes stock that is allocated to orders', async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 10 });
      // Allocation arrives in Phase 6; simulate 7 reserved units directly.
      await ctx.db
        .update(inventoryBalances)
        .set({ allocated: 7 })
        .where(eq(inventoryBalances.locationId, ids.binA1));
      const res = await adjust({
        locationId: ids.binA1,
        itemId: ids.sku1,
        qtyDelta: -4,
        reason: 'DAMAGED',
      });
      expect(res.status).toBe(422);
      expect(res.body.detail).toContain('Only 3 SKU-1 available in A-01 (10 on hand, 7 allocated');
      expect(
        (await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: -3, reason: 'DAMAGED' }))
          .status,
      ).toBe(201);
    });

    it('accepts stock only in active BINs of one warehouse, for items of this tenant', async () => {
      const zone = await adjust({ locationId: ids.zoneA, itemId: ids.sku1, qtyDelta: 1 });
      expect(zone.status).toBe(422);
      expect(zone.body).toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
      expect(zone.body.detail).toBe('A is a ZONE: stock can only be held in a BIN.');
      expect(zone.body.errors[0].path).toBe('body.locationId');

      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 5 });
      const across = await move({
        fromLocationId: ids.binA1,
        toLocationId: ids.binB1,
        itemId: ids.sku1,
        qty: 1,
      });
      expect(across.status).toBe(422);
      expect(across.body.errors[0]).toMatchObject({ path: 'body.toLocationId' });

      const foreignBin = await adjust({ locationId: ids.otherBin, itemId: ids.sku1, qtyDelta: 1 });
      expect(foreignBin.status).toBe(422);
      expect(foreignBin.body).toMatchObject({ code: 'REFERENCE_NOT_FOUND' });

      const unknownItem = await adjust({ locationId: ids.binA1, itemId: newId(), qtyDelta: 1 });
      expect(unknownItem.body).toMatchObject({ code: 'REFERENCE_NOT_FOUND' });
      expect(unknownItem.body.errors[0].path).toBe('body.itemId');
    });

    it('validates input before touching anything', async () => {
      const zero = await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 0 });
      expect(zero.status).toBe(400);
      expect(zero.body.errors).toEqual([{ path: 'body.qtyDelta', message: 'Must not be 0' }]);

      const same = await move({
        fromLocationId: ids.binA1,
        toLocationId: ids.binA1,
        itemId: ids.sku1,
        qty: 1,
      });
      expect(same.status).toBe(400);
      expect(same.body.errors[0].path).toBe('body.toLocationId');

      const noReason = await post('/inventory/adjustments', {
        locationId: ids.binA1,
        itemId: ids.sku1,
        qtyDelta: 1,
      });
      expect(noReason.status).toBe(400);
      expect(noReason.body.errors[0].path).toBe('body.reason');

      const fraction = await move({
        fromLocationId: ids.binA1,
        toLocationId: ids.binA2,
        itemId: ids.sku1,
        qty: 1.5,
      });
      expect(fraction.status).toBe(400);
    });
  });

  describe('permissions and tenancy', () => {
    it('viewer reads, operator moves, manager adjusts, only admin reconciles', async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 5 }, auth.manager);
      expect((await get('/inventory/balances', auth.viewer)).status).toBe(200);
      expect((await get('/inventory/transactions', auth.viewer)).status).toBe(200);

      const body = { fromLocationId: ids.binA1, toLocationId: ids.binA2, itemId: ids.sku1, qty: 1 };
      expect((await move(body, auth.viewer)).status).toBe(403);
      expect((await move(body, auth.operator)).status).toBe(201);
      expect(
        (await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 1 }, auth.operator))
          .status,
      ).toBe(403);

      expect((await get('/inventory/reconcile', auth.manager)).status).toBe(403);
      expect((await get('/inventory/reconcile', auth.admin)).status).toBe(200);
      expect((await get('/inventory/balances')).status).toBe(200);
      expect((await request(app).get('/api/v1/inventory/balances')).status).toBe(401);
    });

    it("never shows another tenant's stock", async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 5 });
      const theirs = BalanceListResponseSchema.parse(
        (await get('/inventory/balances', auth.other)).body,
      );
      expect(theirs.data).toEqual([]);
      const ledger = LedgerListResponseSchema.parse(
        (await get('/inventory/transactions', auth.other)).body,
      );
      expect(ledger.data).toEqual([]);
      // A location id from ACME used as a filter by GLOBEX: same 404 as a made-up id.
      expect((await get(`/inventory/balances?locationId=${ids.binA1}`, auth.other)).status).toBe(
        404,
      );
    });
  });

  describe('lists', () => {
    it('filters balances by subtree, item and zero, and pages with a cursor', async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 3 });
      await adjust({ locationId: ids.binA2, itemId: ids.sku2, qtyDelta: 2 });
      await adjust({ locationId: ids.binB1, itemId: ids.sku1, qtyDelta: 1 });
      await adjust({ locationId: ids.binA2, itemId: ids.sku2, qtyDelta: -2, reason: 'LOST' });

      const list = async (qs: string) =>
        BalanceListResponseSchema.parse((await get(`/inventory/balances?${qs}`)).body);

      expect((await list(`locationId=${ids.zoneA}`)).data.map((b) => b.locationCode)).toEqual([
        'A-01',
      ]);
      expect(
        (await list(`locationId=${ids.zoneA}&hideZero=false`)).data.map(
          (b) => `${b.locationCode}:${b.onHand}`,
        ),
      ).toEqual(['A-01:3', 'A-02:0']);
      expect((await list(`itemId=${ids.sku1}`)).data.map((b) => b.locationCode)).toEqual([
        'A-01',
        'B-01',
      ]);
      expect((await list('q=b-0')).data.map((b) => b.locationCode)).toEqual(['B-01']);

      const first = await list('limit=1');
      expect(first.data).toHaveLength(1);
      expect(first.page.nextCursor).not.toBeNull();
      const second = await list(`limit=1&cursor=${first.page.nextCursor}`);
      expect(second.data[0]?.locationCode).toBe('B-01');
      expect(second.page.nextCursor).toBeNull();
      expect((await get('/inventory/balances?cursor=garbage')).status).toBe(400);
    });

    it('lists the ledger newest first with keyset paging and filters', async () => {
      for (const qty of [1, 2, 3]) {
        await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: qty });
      }
      const page1 = LedgerListResponseSchema.parse(
        (await get('/inventory/transactions?limit=2')).body,
      );
      expect(page1.data.map((e) => e.qtyDelta)).toEqual([3, 2]);
      expect(page1.data.map((e) => e.balanceAfter)).toEqual([6, 3]);
      const page2 = LedgerListResponseSchema.parse(
        (await get(`/inventory/transactions?limit=2&cursor=${page1.page.nextCursor}`)).body,
      );
      expect(page2.data.map((e) => e.qtyDelta)).toEqual([1]);
      expect(page2.page.nextCursor).toBeNull();

      const moves = LedgerListResponseSchema.parse(
        (await get('/inventory/transactions?type=MOVE')).body,
      );
      expect(moves.data).toEqual([]);
      const byBin = LedgerListResponseSchema.parse(
        (await get(`/inventory/transactions?locationId=${ids.binA2}`)).body,
      );
      expect(byBin.data).toEqual([]);
    });
  });

  describe('idempotency', () => {
    it('requires a key on stock changes', async () => {
      const res = await adjust(
        { locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 1 },
        auth.admin,
        null,
      );
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      const bad = await adjust(
        { locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 1 },
        auth.admin,
        'x',
      );
      expect(bad.status).toBe(400);
    });

    it('replays the stored response for a retried request, posting stock once', async () => {
      const key = newId();
      const body = { locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 5 };
      const first = await adjust(body, auth.admin, key);
      const retry = await adjust(body, auth.admin, key);
      expect(first.status).toBe(201);
      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.body).toEqual(first.body);
      expect(await onHand(ids.binA1, ids.sku1)).toBe(5);

      const reused = await adjust({ ...body, qtyDelta: 6 }, auth.admin, key);
      expect(reused.status).toBe(422);
      expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it("never replays one user's stored response to another user (Phase 10)", async () => {
      const key = newId();
      const body = { locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 5 };
      expect((await adjust(body, auth.admin, key)).status).toBe(201);
      // Same org, same key, same body, different person: refused, not replayed.
      const other = await adjust(body, auth.manager, key);
      expect(other.status).toBe(422);
      expect(other.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(other.headers['idempotent-replayed']).toBeUndefined();
      expect(await onHand(ids.binA1, ids.sku1)).toBe(5);
    });

    it('a double tap racing in parallel still posts once', async () => {
      const key = newId();
      const body = { locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 2 };
      const results = await Promise.all([
        adjust(body, auth.admin, key),
        adjust(body, auth.admin, key),
      ]);
      const statuses = results.map((r) => r.status).sort();
      // Either the second waited and replayed (201, 201) or arrived mid-flight (201, 409).
      expect(statuses[0]).toBe(201);
      expect([201, 409]).toContain(statuses[1]);
      expect(await onHand(ids.binA1, ids.sku1)).toBe(2);
    });

    it('frees the key when the request fails, and reclaims a stale claim', async () => {
      const failKey = newId();
      const fail = await adjust(
        { locationId: ids.binA1, itemId: ids.sku1, qtyDelta: -1, reason: 'LOST' },
        auth.admin,
        failKey,
      );
      expect(fail.status).toBe(422);
      await expect
        .poll(async () => {
          const rows = await ctx.db
            .select()
            .from(idempotencyKeys)
            .where(eq(idempotencyKeys.key, failKey));
          return rows.length;
        })
        .toBe(0);

      // A fresh in-progress claim (another request still running) → 409.
      const busyKey = newId();
      const body = { locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 1 };
      const hash = await (async () => {
        const probe = await adjust(body, auth.admin, busyKey); // completes, gives us the stored hash
        expect(probe.status).toBe(201);
        const [row] = await ctx.db
          .select()
          .from(idempotencyKeys)
          .where(eq(idempotencyKeys.key, busyKey));
        return row!.requestHash;
      })();
      const stuckKey = newId();
      await ctx.db.insert(idempotencyKeys).values({
        orgId,
        key: stuckKey,
        method: 'POST',
        path: '/api/v1/inventory/adjustments',
        requestHash: hash,
        status: 'in_progress',
        expiresAt: new Date(Date.now() + 60_000),
      });
      const busy = await adjust(body, auth.admin, stuckKey);
      expect(busy.status).toBe(409);
      expect(busy.body.code).toBe('IDEMPOTENCY_IN_PROGRESS');

      // The same claim, but 5 minutes old: its request must have died → reclaimed → runs.
      await ctx.db.execute(
        sql`UPDATE idempotency_keys SET created_at = now() - interval '5 minutes' WHERE key = ${stuckKey}`,
      );
      const resumed = await adjust(body, auth.admin, stuckKey);
      expect(resumed.status).toBe(201);
      expect(await onHand(ids.binA1, ids.sku1)).toBe(2);
    });
  });

  describe('integrity', () => {
    it('the database refuses to edit or delete ledger rows', async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 5 });
      await expect(
        ctx.db.execute(sql`UPDATE inventory_transactions SET qty_delta = 500`),
      ).rejects.toThrow();
      await expect(ctx.db.execute(sql`DELETE FROM inventory_transactions`)).rejects.toThrow();
      // And the balances CHECK refuses negative stock even if code tried.
      await expect(
        ctx.db.execute(sql`UPDATE inventory_balances SET on_hand = -1`),
      ).rejects.toThrow();
    });

    it('blocks deactivating a bin or an item that still holds stock', async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 4 });
      const bin = LocationSchema.parse((await get(`/locations/${ids.binA1}`)).body);
      const res = await patch(`/locations/${ids.binA1}`, { version: bin.version, isActive: false });
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ code: 'IN_USE' });
      expect(res.body.detail).toBe(
        'A-01 still holds 4 unit(s). Move or adjust the stock out first.',
      );

      const sku = (await get(`/items/${ids.sku1}`)).body as { version: number };
      const itemRes = await patch(`/items/${ids.sku1}`, { version: sku.version, isActive: false });
      expect(itemRes.status).toBe(422);
      expect(itemRes.body.detail).toBe(
        'SKU-1 still has 4 unit(s) in 1 bin(s). Adjust them to 0 first.',
      );

      await adjust({
        locationId: ids.binA1,
        itemId: ids.sku1,
        qtyDelta: -4,
        reason: 'DATA_CORRECTION',
      });
      expect(
        (await patch(`/locations/${ids.binA1}`, { version: bin.version, isActive: false })).status,
      ).toBe(200);
      // An inactive bin can't receive stock either.
      const intoInactive = await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 1 });
      expect(intoInactive.status).toBe(422);
      expect(intoInactive.body.detail).toBe('Bin A-01 is inactive.');
    });
  });

  describe('concurrency', () => {
    it('20 simultaneous adjustments on one bin all count, with an unbroken running balance', async () => {
      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 1 }),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(Array(20).fill(201));
      expect(await onHand(ids.binA1, ids.sku1)).toBe(20);
      const ledger = LedgerListResponseSchema.parse(
        (await get(`/inventory/transactions?locationId=${ids.binA1}&limit=100`)).body,
      );
      // Row locks serialised the writers: every balance from 1 to 20 appears exactly once.
      expect(ledger.data.map((e) => e.balanceAfter).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 20 }, (_, i) => i + 1),
      );
      expect((await reconcileOk()).ok).toBe(true);
    });

    it('two moves racing to empty the same bin: one wins, one is refused', async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 10 });
      const [a, b] = await Promise.all([
        move({ fromLocationId: ids.binA1, toLocationId: ids.binA2, itemId: ids.sku1, qty: 6 }),
        move({ fromLocationId: ids.binA1, toLocationId: ids.binA2, itemId: ids.sku1, qty: 6 }),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 422]);
      expect(await onHand(ids.binA1, ids.sku1)).toBe(4);
      expect(await onHand(ids.binA2, ids.sku1)).toBe(6);
    });

    it('opposite moves at the same time do not deadlock (fixed lock order)', async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 10 });
      await adjust({ locationId: ids.binA2, itemId: ids.sku1, qtyDelta: 10 });
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          i % 2 === 0
            ? move({ fromLocationId: ids.binA1, toLocationId: ids.binA2, itemId: ids.sku1, qty: 1 })
            : move({
                fromLocationId: ids.binA2,
                toLocationId: ids.binA1,
                itemId: ids.sku1,
                qty: 1,
              }),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
      expect((await onHand(ids.binA1, ids.sku1)) + (await onHand(ids.binA2, ids.sku1))).toBe(20);
      const report = await reconcileOk();
      expect(report).toMatchObject({ ok: true, balancesChecked: 2 });
    });

    it('reconcile reports a balance that disagrees with the ledger', async () => {
      await adjust({ locationId: ids.binA1, itemId: ids.sku1, qtyDelta: 5 });
      // Simulate a bug that wrote the balance without the ledger.
      await ctx.db
        .update(inventoryBalances)
        .set({ onHand: 7 })
        .where(eq(inventoryBalances.locationId, ids.binA1));
      const report = await reconcileOk();
      expect(report.ok).toBe(false);
      expect(report.mismatches).toEqual([
        expect.objectContaining({ locationCode: 'A-01', sku: 'SKU-1', ledgerSum: 5, onHand: 7 }),
      ]);
    });
  });
});
