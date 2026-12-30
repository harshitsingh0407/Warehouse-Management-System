import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import {
  CountSchema,
  DashboardSchema,
  NextTaskResponseSchema,
  permissionsForRole,
  ProblemDetailsSchema,
  TaskListResponseSchema,
  type Count,
  type Dashboard,
} from '@wms/shared';
import { withTx } from '../../db/client.js';
import { asnLines, asns, orders, receiptLines, tasks } from '../../db/schema/index.js';
import { newId } from '../../lib/ids.js';
import type { RequestContext } from '../../lib/request-context.js';
import { silentLogger } from '../../test/helpers.js';
import {
  createIntegrationContext,
  createOrgWithUsers,
  signIn,
  TEST_DB_URL,
  truncateAll,
  type IntegrationContext,
} from '../../test/integration.js';
import { postMovement, type MovementInput } from '../inventory/inventory.posting.js';

/**
 * GET /dashboard (Phase 9) on the real wms_test database: every section's numbers on known
 * data, "today" in the warehouse time zone (a movement at 23:30 local is yesterday), accuracy
 * from closed counts (variance, empty bin, recount), role-dependent fields, a brand-new
 * organization, 404 for another tenant's warehouse, and tenant isolation.
 */
describe.skipIf(!TEST_DB_URL)('dashboard (integration)', () => {
  let ctx: IntegrationContext;
  let app: ReturnType<IntegrationContext['app']>;
  const auth = { manager: '', operator: '', viewer: '', other: '' };
  const org = { acme: '', globex: '', managerId: '' };
  const ids = {
    warehouse: '',
    a1: '',
    a2: '',
    a3: '',
    quarantine: '',
    dock: '',
    staging: '',
    sku1: '',
    sku2: '',
    supplier: '',
    customer: '',
  };
  const TZ = 'Asia/Kolkata'; // UTC+05:30, no daylight saving: easy to reason about

  beforeAll(() => {
    ctx = createIntegrationContext();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  // ------------------------------------------------------------------ helpers

  const get = (path: string, who: string, on = app) =>
    request(on).get(`/api/v1${path}`).set('Authorization', who);
  const post = (path: string, body: object, who: string, key: string | null = newId()) => {
    const req = request(app).post(`/api/v1${path}`).set('Authorization', who);
    if (key) req.set('Idempotency-Key', key);
    return req.send(body);
  };
  async function created(path: string, body: object): Promise<string> {
    const res = await post(path, body, auth.manager, null);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body as { id: string }).id;
  }

  async function dashboard(who: string, query = '', on = app): Promise<Dashboard> {
    const res = await get(`/dashboard${query}`, who, on);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return DashboardSchema.parse(res.body);
  }

  /** Post a movement directly (to choose its time), as the ACME manager. */
  async function postAt(input: MovementInput) {
    const actor: RequestContext = {
      requestId: 'test',
      ip: undefined,
      userAgent: undefined,
      log: silentLogger,
      auth: {
        userId: org.managerId,
        orgId: org.acme,
        role: 'manager',
        sessionId: 'test',
        permissions: permissionsForRole('manager'),
      },
    };
    await withTx(ctx.db, (tx) => postMovement(tx, actor, input));
  }

  const adjust = (locationId: string, itemId: string, qtyDelta: number) =>
    post('/inventory/adjustments', { locationId, itemId, qtyDelta, reason: 'FOUND' }, auth.manager);

  /** Today's date in the warehouse, as the API should compute it. */
  const localToday = (at = new Date()) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(at);

  // ------------------------------------------------------------------ fixture

  beforeEach(async () => {
    app = ctx.app();
    await truncateAll(ctx.db);
    const acme = await createOrgWithUsers(ctx.db, 'ACME', [
      { email: 'manager@acme.test', role: 'manager' },
      { email: 'operator@acme.test', role: 'operator' },
      { email: 'viewer@acme.test', role: 'viewer' },
    ]);
    const globex = await createOrgWithUsers(ctx.db, 'GLOBEX', [
      { email: 'admin@globex.test', role: 'admin' },
    ]);
    org.acme = acme.orgId;
    org.globex = globex.orgId;
    org.managerId = acme.userIds['manager@acme.test']!;
    [auth.manager, auth.operator, auth.viewer, auth.other] = await Promise.all([
      signIn(app, 'manager@acme.test'),
      signIn(app, 'operator@acme.test'),
      signIn(app, 'viewer@acme.test'),
      signIn(app, 'admin@globex.test'),
    ]);

    ids.warehouse = await created('/warehouses', { code: 'MAIN', name: 'Main', timezone: TZ });
    const bin = (code: string, type: string) =>
      created('/locations', { warehouseId: ids.warehouse, code, kind: 'BIN', type });
    ids.a1 = await bin('A-01', 'STORAGE');
    ids.a2 = await bin('A-02', 'STORAGE');
    ids.a3 = await bin('A-03', 'STORAGE');
    ids.quarantine = await bin('Q-01', 'QUARANTINE');
    ids.dock = await bin('DOCK', 'RECEIVING');
    ids.staging = await bin('STAGE', 'STAGING');
    ids.sku1 = await created('/items', { sku: 'SKU-1', name: 'One' });
    ids.sku2 = await created('/items', { sku: 'SKU-2', name: 'Two' });
    ids.supplier = await created('/partners', { type: 'SUPPLIER', code: 'SUP-1', name: 'Sup' });
    ids.customer = await created('/partners', { type: 'CUSTOMER', code: 'CUS-1', name: 'Cus' });
  });

  // ------------------------------------------------------------------ tests

  it('a brand-new organization gets no warehouse and no numbers, not an error', async () => {
    const d = await dashboard(auth.other);
    expect(d).toMatchObject({ warehouses: [], warehouse: null, today: null });
    expect(d.stock).toBeUndefined();
    expect(d.movements).toBeUndefined();
  });

  it('counts stock, quarantine and storage-bin occupancy for the warehouse', async () => {
    expect((await adjust(ids.a1, ids.sku1, 10)).status).toBe(201);
    expect((await adjust(ids.a2, ids.sku2, 5)).status).toBe(201);
    expect((await adjust(ids.quarantine, ids.sku1, 3)).status).toBe(201);

    const d = await dashboard(auth.manager);
    expect(d.warehouse).toMatchObject({ id: ids.warehouse, code: 'MAIN', timezone: TZ });
    expect(d.today).toBe(localToday());
    expect(d.stock).toEqual({
      unitsOnHand: 18,
      unitsAllocated: 0,
      skusInStock: 2,
      storageBinsUsed: 2, // A-01, A-02 (Q-01 is not a STORAGE bin)
      storageBinsTotal: 3,
      quarantineUnits: 3,
      quarantineBin: { id: ids.quarantine, code: 'Q-01' },
    });
  });

  it('groups movements by calendar day in the WAREHOUSE time zone, units counted once', async () => {
    // 20:00 UTC on 10 March = 01:30 on 11 March in Kolkata: "today" there is the 11th.
    const now = new Date('2026-03-10T20:00:00Z');
    const clockApp = ctx.app({ now: () => now });
    const who = await signIn(clockApp, 'manager@acme.test');

    await postAt({
      type: 'ADJUSTMENT',
      reason: 'INITIAL_STOCK',
      occurredAt: new Date('2026-03-05T06:00:00Z'),
      lines: [
        { locationId: ids.a1, itemId: ids.sku1, qtyDelta: 10 },
        { locationId: ids.a2, itemId: ids.sku2, qtyDelta: 5 },
      ],
    });
    // 18:00 UTC = 23:30 local on the 10th → YESTERDAY in the warehouse.
    await postAt({
      type: 'RECEIPT',
      occurredAt: new Date('2026-03-10T18:00:00Z'),
      lines: [{ locationId: ids.dock, itemId: ids.sku2, qtyDelta: 6 }],
    });
    // 19:00 UTC = 00:30 local on the 11th → TODAY. Two legs, 4 units moved.
    await postAt({
      type: 'MOVE',
      occurredAt: new Date('2026-03-10T19:00:00Z'),
      lines: [
        { locationId: ids.a1, itemId: ids.sku1, qtyDelta: -4 },
        { locationId: ids.a3, itemId: ids.sku1, qtyDelta: 4 },
      ],
    });
    // 15 days before: outside the 14-day window.
    await postAt({
      type: 'ADJUSTMENT',
      reason: 'FOUND',
      occurredAt: new Date('2026-02-24T06:00:00Z'),
      lines: [{ locationId: ids.a2, itemId: ids.sku2, qtyDelta: 1 }],
    });

    const d = await dashboard(who, '', clockApp);
    expect(d.today).toBe('2026-03-11');
    expect(d.generatedAt).toBe(now.toISOString());
    const days = d.movements!;
    expect(days).toHaveLength(14);
    expect(days[0]!.date).toBe('2026-02-26');
    expect(days.at(-1)).toEqual({
      date: '2026-03-11',
      RECEIPT: 0,
      MOVE: 4,
      PICK: 0,
      SHIP: 0,
      ADJUSTMENT: 0,
    });
    expect(days.find((x) => x.date === '2026-03-10')).toMatchObject({ RECEIPT: 6, MOVE: 0 });
    expect(days.find((x) => x.date === '2026-03-05')).toMatchObject({ ADJUSTMENT: 15 });
    const total = days.reduce((n, x) => n + x.RECEIPT + x.MOVE + x.PICK + x.SHIP + x.ADJUSTMENT, 0);
    expect(total).toBe(25); // the February adjustment is outside the window
  });

  it('shows open work per type with the oldest waiting time and stale tasks', async () => {
    const count = await post(
      '/counts',
      { warehouseId: ids.warehouse, locationIds: [ids.a1, ids.a2, ids.a3] },
      auth.manager,
      null,
    );
    expect(count.status, JSON.stringify(count.body)).toBe(201);
    const taken = NextTaskResponseSchema.parse(
      (await post('/tasks/next', { type: 'COUNT' }, auth.operator, null)).body,
    );
    expect(taken.task).not.toBeNull();

    // One of the open tasks has been waiting 5 hours.
    const open = TaskListResponseSchema.parse(
      (await get('/tasks?status=OPEN', auth.manager)).body,
    ).data;
    const fiveHoursAgo = new Date(Date.now() - 5 * 3_600_000);
    await ctx.db.update(tasks).set({ createdAt: fiveHoursAgo }).where(eq(tasks.id, open[0]!.id));

    const d = await dashboard(auth.manager);
    expect(d.work!.types).toEqual([
      { type: 'PUTAWAY', open: 0, inProgress: 0, oldestOpenAt: null, staleOpen: 0 },
      { type: 'PICK', open: 0, inProgress: 0, oldestOpenAt: null, staleOpen: 0 },
      {
        type: 'COUNT',
        open: 2,
        inProgress: 1,
        oldestOpenAt: fiveHoursAgo.toISOString(),
        staleOpen: 1,
      },
    ]);
  });

  it('summarises inbound and outbound for today', async () => {
    const today = localToday();
    const asn = (asnNumber: string, status: 'OPEN' | 'ARRIVED' | 'CLOSED', expectedDate: string) =>
      ctx.db
        .insert(asns)
        .values({
          orgId: org.acme,
          asnNumber,
          supplierId: ids.supplier,
          warehouseId: ids.warehouse,
          status,
          expectedDate,
          ...(status === 'OPEN'
            ? {}
            : { carrier: 'DHL', dockLocationId: ids.dock, arrivedAt: new Date() }),
        })
        .returning({ id: asns.id });
    const [due] = await asn('ASN-1', 'OPEN', today);
    await asn('ASN-2', 'OPEN', '2030-01-01');
    const [arrived] = await asn('ASN-3', 'ARRIVED', today);
    await asn('ASN-4', 'CLOSED', today);
    expect(due).toBeDefined();

    const [line] = await ctx.db
      .insert(asnLines)
      .values({ orgId: org.acme, asnId: arrived!.id, lineNo: 1, itemId: ids.sku1, expectedQty: 99 })
      .returning({ id: asnLines.id });
    const receipt = (
      qty: number,
      condition: 'GOOD' | 'DAMAGED',
      extra: Partial<typeof receiptLines.$inferInsert> = {},
    ) => ({
      orgId: org.acme,
      asnId: arrived!.id,
      asnLineId: line!.id,
      itemId: ids.sku1,
      qty,
      condition,
      locationId: ids.dock,
      movementId: newId(),
      ...extra,
    });
    await ctx.db.insert(receiptLines).values([
      receipt(8, 'GOOD'),
      receipt(2, 'DAMAGED'),
      receipt(5, 'DAMAGED', { voidedAt: new Date(), voidMovementId: newId() }), // voided: ignored
      receipt(4, 'DAMAGED', { createdAt: new Date(Date.now() - 10 * 86_400_000) }), // too old
    ]);

    const order = (
      orderNumber: string,
      status: 'OPEN' | 'PARTIALLY_ALLOCATED' | 'SHIPPED' | 'CANCELLED',
      extra: Partial<typeof orders.$inferInsert> = {},
    ) => ({
      orgId: org.acme,
      orderNumber,
      customerId: ids.customer,
      warehouseId: ids.warehouse,
      status,
      ...extra,
    });
    await ctx.db.insert(orders).values([
      order('SO-1', 'OPEN', { shipBy: '2020-01-01' }), // late
      order('SO-2', 'PARTIALLY_ALLOCATED'),
      order('SO-3', 'SHIPPED', { shippedAt: new Date() }),
      order('SO-4', 'SHIPPED', { shippedAt: new Date(Date.now() - 3 * 86_400_000) }),
      order('SO-5', 'CANCELLED', { shipBy: '2020-01-01' }),
    ]);
    // 3 units shipped today (ledger), out of 5 staged.
    expect((await adjust(ids.staging, ids.sku1, 5)).status).toBe(201);
    await postAt({
      type: 'SHIP',
      lines: [{ locationId: ids.staging, itemId: ids.sku1, qtyDelta: -3 }],
    });

    const d = await dashboard(auth.manager);
    expect(d.inbound).toEqual({
      byStatus: [
        { status: 'OPEN', count: 2 },
        { status: 'ARRIVED', count: 1 },
        { status: 'RECEIVING', count: 0 },
        { status: 'RECEIVED', count: 0 },
      ],
      expectedToday: 1,
      unitsReceivedToday: 10,
      damagedUnits: 2,
    });
    expect(d.outbound).toEqual({
      byStatus: [
        { status: 'OPEN', count: 1 },
        { status: 'PARTIALLY_ALLOCATED', count: 1 },
        { status: 'ALLOCATED', count: 0 },
        { status: 'PICKING', count: 0 },
        { status: 'PICKED', count: 0 },
      ],
      ordersShippedToday: 1,
      unitsShippedToday: 3,
      dueOrLate: 1,
    });
  });

  it('measures accuracy from closed counts: variance, empty bin, recount; units only for approvers', async () => {
    expect((await adjust(ids.a1, ids.sku1, 10)).status).toBe(201);
    expect((await adjust(ids.a2, ids.sku2, 5)).status).toBe(201);

    const countOf = async (res: request.Response, status = 200): Promise<Count> => {
      expect(res.status, JSON.stringify(res.body)).toBe(status);
      return CountSchema.parse(res.body);
    };
    const countBin = async (count: Count, locationId: string, lines: object[]) => {
      const list = TaskListResponseSchema.parse(
        (await get(`/tasks?countId=${count.id}`, auth.manager)).body,
      ).data;
      const task = list.find((t) => t.fromLocation.id === locationId)!;
      const res = await post(
        `/tasks/${task.id}/complete`,
        { scannedLocationId: locationId, lines },
        auth.operator,
      );
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    };
    const reload = async (count: Count) => countOf(await get(`/counts/${count.id}`, auth.manager));

    // Count 1: A-01 miscounted (9 of 10), then recounted right; A-02 exact; A-03 empty, found empty.
    let first = await countOf(
      await post(
        '/counts',
        { warehouseId: ids.warehouse, locationIds: [ids.a1, ids.a2, ids.a3] },
        auth.manager,
        null,
      ),
      201,
    );
    await countBin(first, ids.a1, [{ itemId: ids.sku1, countedQty: 9 }]);
    await countBin(first, ids.a2, [{ itemId: ids.sku2, countedQty: 5 }]);
    await countBin(first, ids.a3, []);
    first = await reload(first);
    expect(first.status).toBe('REVIEW');

    let d = await dashboard(auth.manager);
    expect(d.accuracy).toMatchObject({ countsInReview: 1, binsCounted: 0, accuracyPct: null });

    first = await countOf(
      await post(
        `/counts/${first.id}/recount`,
        { version: first.version, locationIds: [ids.a1] },
        auth.manager,
      ),
    );
    await countBin(first, ids.a1, [{ itemId: ids.sku1, countedQty: 10 }]);
    first = await reload(first);
    await countOf(
      await post(`/counts/${first.id}/approve`, { version: first.version }, auth.manager),
    );

    d = await dashboard(auth.manager);
    expect(d.accuracy).toEqual({
      windowDays: 30,
      binsCounted: 3,
      binsExact: 3, // the recount fixed A-01; the empty bin counts as exact
      accuracyPct: 100,
      countsInReview: 0,
      unitsAdjustedNet: 0,
      unitsAdjustedAbs: 0,
    });

    // Count 2: A-01 really is one short this time → approved variance.
    let second = await countOf(
      await post(
        '/counts',
        { warehouseId: ids.warehouse, locationIds: [ids.a1] },
        auth.manager,
        null,
      ),
      201,
    );
    await countBin(second, ids.a1, [{ itemId: ids.sku1, countedQty: 9 }]);
    second = await reload(second);
    await countOf(
      await post(`/counts/${second.id}/approve`, { version: second.version }, auth.manager),
    );

    d = await dashboard(auth.manager);
    expect(d.accuracy).toMatchObject({
      binsCounted: 4,
      binsExact: 3,
      accuracyPct: 75,
      unitsAdjustedNet: -1,
      unitsAdjustedAbs: 1,
    });

    // A viewer sees the accuracy, but not how many units were written off (counts:approve).
    const viewer = await dashboard(auth.viewer);
    expect(viewer.accuracy).toMatchObject({
      accuracyPct: 75,
      unitsAdjustedNet: null,
      unitsAdjustedAbs: null,
    });
  });

  it('switches warehouse, 404s another tenant’s warehouse, and never mixes tenants', async () => {
    expect((await adjust(ids.a1, ids.sku1, 10)).status).toBe(201);
    const second = await created('/warehouses', { code: 'EAST', name: 'East', timezone: 'UTC' });

    const main = await dashboard(auth.manager);
    expect(main.warehouses.map((w) => w.code)).toEqual(['EAST', 'MAIN']);
    // Default = first active warehouse by code (EAST, empty); MAIN on request.
    expect(main.warehouse?.code).toBe('EAST');
    expect(main.stock?.unitsOnHand).toBe(0);
    const chosen = await dashboard(auth.manager, `?warehouseId=${ids.warehouse}`);
    expect(chosen.stock?.unitsOnHand).toBe(10);
    expect(second).toBeTruthy();

    const res = await get(`/dashboard?warehouseId=${ids.warehouse}`, auth.other);
    expect(res.status).toBe(404);
    expect(ProblemDetailsSchema.parse(res.body).code).toBe('NOT_FOUND');

    const bad = await get('/dashboard?warehouseId=nope', auth.manager);
    expect(bad.status).toBe(400);
    expect(ProblemDetailsSchema.parse(bad.body).code).toBe('VALIDATION_FAILED');
  });
});
