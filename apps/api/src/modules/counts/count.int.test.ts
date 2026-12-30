import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, asc, eq } from 'drizzle-orm';
import {
  CountListResponseSchema,
  CountSchema,
  NextTaskResponseSchema,
  ProblemDetailsSchema,
  TaskListResponseSchema,
  TaskSchema,
  type Count,
  type Task,
} from '@wms/shared';
import { auditLog, inventoryBalances, inventoryTransactions } from '../../db/schema/index.js';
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
 * Cycle counts end to end on the real wms_test database: the demo story (count A-01, 6 found
 * where 7 were expected, approve → 6 on hand, ledger row CC-0001), the blind rule, unexpected /
 * missing items and empty bins, recounts, the stale check, separation of duties, counts below
 * reserved stock, open-count conflicts, races, idempotency, permissions and tenants.
 */
describe.skipIf(!TEST_DB_URL)('cycle counts (integration)', () => {
  let ctx: IntegrationContext;
  let app: ReturnType<IntegrationContext['app']>;
  const auth = { admin: '', manager: '', operator: '', viewer: '', other: '' };
  const ids = {
    warehouse: '',
    a1: '',
    a2: '',
    a3: '',
    quarantine: '',
    staging: '',
    sku100: '',
    sku200: '',
    customer: '',
  };

  beforeAll(() => {
    ctx = createIntegrationContext();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  // ------------------------------------------------------------------ http helpers

  const post = (path: string, body: object, who = auth.admin, key: string | null = newId()) => {
    const req = request(app).post(`/api/v1${path}`).set('Authorization', who);
    if (key) req.set('Idempotency-Key', key);
    return req.send(body);
  };
  const get = (path: string, who = auth.admin) =>
    request(app).get(`/api/v1${path}`).set('Authorization', who);

  async function created(path: string, body: object, who = auth.admin): Promise<{ id: string }> {
    const res = await post(path, body, who, null);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { id: string };
  }

  function problem(res: request.Response, status: number, code: string) {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    const p = ProblemDetailsSchema.parse(res.body);
    expect(p.code).toBe(code);
    return p;
  }

  function countOf(res: request.Response, status = 200): Count {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return CountSchema.parse(res.body);
  }

  // ------------------------------------------------------------------ domain helpers

  async function stock(locationId: string, qtyDelta: number, itemId = ids.sku100) {
    const res = await post(
      '/inventory/adjustments',
      { locationId, itemId, qtyDelta, reason: 'FOUND' },
      auth.manager,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }

  async function balance(locationId: string, itemId = ids.sku100) {
    const [row] = await ctx.db
      .select({ onHand: inventoryBalances.onHand, allocated: inventoryBalances.allocated })
      .from(inventoryBalances)
      .where(
        and(eq(inventoryBalances.locationId, locationId), eq(inventoryBalances.itemId, itemId)),
      );
    return row ?? { onHand: 0, allocated: 0 };
  }

  const createCount = async (locationIds: string[], who = auth.manager) =>
    countOf(await post('/counts', { warehouseId: ids.warehouse, locationIds }, who, null), 201);

  const getCount = async (id: string, who = auth.manager) =>
    countOf(await get(`/counts/${id}`, who));

  /** The open COUNT task of one bin of a count. */
  async function countTask(countId: string, locationId: string): Promise<Task> {
    const res = await get(`/tasks?countId=${countId}`);
    expect(res.status).toBe(200);
    const task = TaskListResponseSchema.parse(res.body).data.find(
      (t) => t.fromLocation.id === locationId,
    );
    expect(task, 'open count task for bin').toBeDefined();
    return task!;
  }

  const submit = (
    taskId: string,
    scannedLocationId: string,
    lines: Array<{ itemId: string; countedQty: number }>,
    who = auth.operator,
    key = newId(),
  ) => post(`/tasks/${taskId}/complete`, { scannedLocationId, lines }, who, key);

  /** Count one bin of a count as `who` and expect success. */
  async function countBin(
    count: Count,
    locationId: string,
    lines: Array<{ itemId: string; countedQty: number }>,
    who = auth.operator,
  ): Promise<Task> {
    const task = await countTask(count.id, locationId);
    const res = await submit(task.id, locationId, lines, who);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return TaskSchema.parse(res.body);
  }

  const approve = (count: Count, who = auth.manager, key = newId()) =>
    post(`/counts/${count.id}/approve`, { version: count.version }, who, key);

  const countVarianceLedger = () =>
    ctx.db
      .select({
        locationId: inventoryTransactions.locationId,
        itemId: inventoryTransactions.itemId,
        qty: inventoryTransactions.qtyDelta,
        reference: inventoryTransactions.reference,
        movementId: inventoryTransactions.movementId,
      })
      .from(inventoryTransactions)
      .where(eq(inventoryTransactions.reason, 'COUNT_VARIANCE'))
      .orderBy(asc(inventoryTransactions.id));

  beforeEach(async () => {
    app = ctx.app();
    await truncateAll(ctx.db);
    await createOrgWithUsers(ctx.db, 'ACME', [
      { email: 'admin@acme.test', role: 'admin' },
      { email: 'manager@acme.test', role: 'manager' },
      { email: 'operator@acme.test', role: 'operator' },
      { email: 'viewer@acme.test', role: 'viewer' },
    ]);
    await createOrgWithUsers(ctx.db, 'GLOBEX', [{ email: 'admin@globex.test', role: 'admin' }]);
    [auth.admin, auth.manager, auth.operator, auth.viewer, auth.other] = await Promise.all([
      signIn(app, 'admin@acme.test'),
      signIn(app, 'manager@acme.test'),
      signIn(app, 'operator@acme.test'),
      signIn(app, 'viewer@acme.test'),
      signIn(app, 'admin@globex.test'),
    ]);

    ids.warehouse = (await created('/warehouses', { code: 'MAIN', name: 'Main' })).id;
    const bin = async (code: string, type: string) =>
      (await created('/locations', { warehouseId: ids.warehouse, code, kind: 'BIN', type })).id;
    ids.a1 = await bin('A-01', 'STORAGE');
    ids.a2 = await bin('A-02', 'STORAGE');
    ids.a3 = await bin('A-03', 'STORAGE');
    ids.quarantine = await bin('QC-01', 'QUARANTINE');
    ids.staging = await bin('STAGING', 'STAGING');
    ids.sku100 = (await created('/items', { sku: 'SKU-100', name: 'Drill' })).id;
    ids.sku200 = (await created('/items', { sku: 'SKU-200', name: 'Driver' })).id;
    ids.customer = (
      await created('/partners', { type: 'CUSTOMER', code: 'CUST-1001', name: 'Bright Hardware' })
    ).id;
  });

  // ------------------------------------------------------------------ blind rule: no side door

  it('hides a bin being counted from balances and the ledger for counters (Phase 10)', async () => {
    await stock(ids.a1, 7);
    await stock(ids.a2, 3);
    const visibleBins = async (who: string) => ({
      balances: (
        (await get('/inventory/balances?limit=100', who)).body as {
          data: { locationCode: string }[];
        }
      ).data.map((b) => b.locationCode),
      ledger: (
        (await get(`/inventory/transactions?locationId=${ids.a1}`, who)).body as {
          data: unknown[];
        }
      ).data.length,
    });
    expect(await visibleBins(auth.operator)).toEqual({ balances: ['A-01', 'A-02'], ledger: 1 });

    const count = await createCount([ids.a1]);
    // Counting A-01: the operator can no longer read its stock any other way…
    expect(await visibleBins(auth.operator)).toEqual({ balances: ['A-02'], ledger: 0 });
    // …the manager (counts:approve, who sees expected quantities anyway) still can.
    expect(await visibleBins(auth.manager)).toEqual({ balances: ['A-01', 'A-02'], ledger: 1 });

    // Counted: no open COUNT task on A-01 any more, so it is visible again.
    await countBin(count, ids.a1, [{ itemId: ids.sku100, countedQty: 7 }]);
    expect(await visibleBins(auth.operator)).toEqual({ balances: ['A-01', 'A-02'], ledger: 1 });
  });

  it('caps how many tasks one person can claim at once (Phase 10)', async () => {
    const bins = [ids.a1, ids.a2, ids.a3, ids.quarantine];
    for (const b of bins) await stock(b, 1);
    const count = await createCount(bins);
    const tasks = await Promise.all(bins.map((b) => countTask(count.id, b)));
    // 4 bins in this count + MAX 5: claim all four, then prove the 6th is refused via a 2nd count.
    for (const t of tasks)
      expect((await post(`/tasks/${t.id}/claim`, {}, auth.operator, null)).status).toBe(200);
    const extra = await created('/locations', {
      warehouseId: ids.warehouse,
      code: 'A-04',
      kind: 'BIN',
      type: 'STORAGE',
    });
    const extra2 = await created('/locations', {
      warehouseId: ids.warehouse,
      code: 'A-05',
      kind: 'BIN',
      type: 'STORAGE',
    });
    await stock(extra.id, 1);
    await stock(extra2.id, 1);
    const second = await createCount([extra.id, extra2.id]);
    const fifth = await countTask(second.id, extra.id);
    const sixth = await countTask(second.id, extra2.id);
    expect((await post(`/tasks/${fifth.id}/claim`, {}, auth.operator, null)).status).toBe(200);
    problem(
      await post(`/tasks/${sixth.id}/claim`, {}, auth.operator, null),
      422,
      'TASK_INVALID_STATE',
    );
  });

  // ------------------------------------------------------------------ the demo story

  it('runs the demo story: count A-01 blind, 6 found vs 7 expected, approve → 6 on hand', async () => {
    await stock(ids.a1, 7);
    const count = await createCount([ids.a1]);
    expect(count).toMatchObject({
      countNumber: 'CC-0001',
      status: 'COUNTING',
      binCount: 1,
      countedBins: 0,
      expectedVisible: true,
    });
    expect(count.bins).toMatchObject([
      { location: { code: 'A-01' }, status: 'PENDING', attempt: 1, lines: [] },
    ]);

    // The operator asks for work and gets a BLIND task: the bin, no item, no quantity.
    const next = NextTaskResponseSchema.parse(
      (await post('/tasks/next', { type: 'COUNT' }, auth.operator, null)).body,
    );
    expect(next.task).toMatchObject({
      type: 'COUNT',
      status: 'IN_PROGRESS',
      fromLocation: { code: 'A-01' },
      itemId: null,
      sku: null,
      qty: null,
      count: { code: 'CC-0001' },
    });

    // Wrong bin scanned: refused, nothing recorded.
    problem(
      await submit(next.task!.id, ids.a2, [{ itemId: ids.sku100, countedQty: 6 }]),
      422,
      'WRONG_LOCATION',
    );

    const done = TaskSchema.parse(
      (await submit(next.task!.id, ids.a1, [{ itemId: ids.sku100, countedQty: 6 }])).body,
    );
    expect(done.status).toBe('DONE');
    expect(await balance(ids.a1)).toEqual({ onHand: 7, allocated: 0 }); // counting moves nothing

    // The operator (no counts:approve) still can't see what the system expected.
    const blind = await getCount(count.id, auth.operator);
    expect(blind.expectedVisible).toBe(false);
    expect(blind.bins[0]!.lines).toMatchObject([
      { sku: 'SKU-100', countedQty: 6, expectedQty: null, variance: null, recountSuggested: null },
    ]);

    // The manager sees the variance; 1 of 7 is more than 10 %, so a recount is suggested.
    const review = await getCount(count.id);
    expect(review).toMatchObject({ status: 'REVIEW', countedBins: 1 });
    expect(review.reviewAt).not.toBeNull();
    expect(review.bins[0]).toMatchObject({
      status: 'COUNTED',
      countedBy: { name: 'operator' },
      lines: [
        {
          sku: 'SKU-100',
          expectedQty: 7,
          countedQty: 6,
          variance: -1,
          recountSuggested: true,
          status: 'COUNTED',
        },
      ],
    });

    const closed = countOf(await approve(review));
    expect(closed).toMatchObject({ status: 'CLOSED', approvedBy: 'manager' });
    expect(closed.bins[0]).toMatchObject({ status: 'APPROVED', lines: [{ status: 'APPROVED' }] });
    expect(closed.bins[0]!.lines[0]!.movementId).not.toBeNull();
    expect(await balance(ids.a1)).toEqual({ onHand: 6, allocated: 0 });

    const ledger = await countVarianceLedger();
    expect(ledger).toEqual([
      expect.objectContaining({ locationId: ids.a1, qty: -1, reference: 'CC-0001' }),
    ]);
    expect(ledger[0]!.movementId).toBe(closed.bins[0]!.lines[0]!.movementId);

    const actions = (
      await ctx.db.select({ action: auditLog.action }).from(auditLog).orderBy(asc(auditLog.id))
    )
      .map((a) => a.action)
      .filter((a) => a.startsWith('counts.'));
    expect(actions).toEqual([
      'counts.count.created',
      'counts.count.counted',
      'counts.count.review',
      'counts.count.approved',
    ]);

    const list = CountListResponseSchema.parse((await get('/counts?status=CLOSED')).body);
    expect(list.data.map((c) => c.countNumber)).toEqual(['CC-0001']);
  });

  it('records missing items as 0, unexpected items with expected 0, and empty bins', async () => {
    await stock(ids.a1, 5); // SKU-100 expected in A-01
    const count = await createCount([ids.a1, ids.a2]);

    // A-01: SKU-100 is not there at all, but 3 × SKU-200 are. A-02: empty, nothing expected.
    await countBin(count, ids.a1, [{ itemId: ids.sku200, countedQty: 3 }]);
    await countBin(count, ids.a2, []);

    const review = await getCount(count.id);
    expect(review.status).toBe('REVIEW');
    const a1 = review.bins.find((b) => b.location.code === 'A-01')!;
    expect(a1.lines.map((l) => [l.sku, l.expectedQty, l.countedQty, l.variance])).toEqual([
      ['SKU-100', 5, 0, -5],
      ['SKU-200', 0, 3, 3],
    ]);
    expect(review.bins.find((b) => b.location.code === 'A-02')).toMatchObject({
      status: 'COUNTED',
      lines: [],
    });

    countOf(await approve(review));
    expect(await balance(ids.a1, ids.sku100)).toEqual({ onHand: 0, allocated: 0 });
    expect(await balance(ids.a1, ids.sku200)).toEqual({ onHand: 3, allocated: 0 });
    // One ADJUSTMENT movement for A-01 with both lines; nothing for the empty bin.
    const ledger = await countVarianceLedger();
    expect(ledger).toHaveLength(2);
    expect(new Set(ledger.map((l) => l.movementId)).size).toBe(1);
  });

  it('a recount keeps the first attempt as history and approves the new one', async () => {
    await stock(ids.a1, 7);
    const count = await createCount([ids.a1]);
    await countBin(count, ids.a1, [{ itemId: ids.sku100, countedQty: 1 }]);
    const review = await getCount(count.id);

    const recounting = countOf(
      await post(`/counts/${count.id}/recount`, {
        version: review.version,
        locationIds: [ids.a1],
      }),
    );
    expect(recounting.status).toBe('COUNTING');
    expect(recounting.bins[0]).toMatchObject({
      status: 'PENDING',
      attempt: 2,
      lines: [{ attempt: 1, countedQty: 1, status: 'SUPERSEDED' }],
    });

    await countBin(recounting, ids.a1, [{ itemId: ids.sku100, countedQty: 7 }]);
    const second = await getCount(count.id);
    expect(second.status).toBe('REVIEW');
    expect(second.bins[0]!.lines.map((l) => [l.attempt, l.countedQty, l.status])).toEqual([
      [2, 7, 'COUNTED'],
      [1, 1, 'SUPERSEDED'],
    ]);

    // No variance: approved without any movement.
    const closed = countOf(await approve(second));
    expect(closed.bins[0]!.lines[0]).toMatchObject({ status: 'APPROVED', movementId: null });
    expect(await countVarianceLedger()).toEqual([]);
    expect(await balance(ids.a1)).toEqual({ onHand: 7, allocated: 0 });
  });

  it('refuses to approve when the bin changed after counting (COUNT_STALE)', async () => {
    await stock(ids.a1, 7);
    const count = await createCount([ids.a1]);
    await countBin(count, ids.a1, [{ itemId: ids.sku100, countedQty: 6 }]);

    await stock(ids.a1, 2); // someone puts 2 more into A-01 before the review
    const p = problem(await approve(await getCount(count.id)), 422, 'COUNT_STALE');
    expect(p.detail).toContain('A-01');
    expect(await balance(ids.a1)).toEqual({ onHand: 9, allocated: 0 });

    // A new item arriving in the bin makes it stale too.
    const other = await createCount([ids.a2]);
    await countBin(other, ids.a2, []);
    await stock(ids.a2, 4, ids.sku200);
    problem(await approve(await getCount(other.id)), 422, 'COUNT_STALE');
  });

  it('a reservation made after counting does not make the count stale', async () => {
    await stock(ids.a1, 7);
    const count = await createCount([ids.a1]);
    await countBin(count, ids.a1, [{ itemId: ids.sku100, countedQty: 7 }]);
    const order = await created(
      '/orders',
      {
        orderNumber: 'SO-5001',
        customerId: ids.customer,
        warehouseId: ids.warehouse,
        lines: [{ itemId: ids.sku100, qty: 2 }],
      },
      auth.manager,
    );
    expect((await post(`/orders/${order.id}/allocate`, {}, auth.manager)).status).toBe(200);
    countOf(await approve(await getCount(count.id)));
  });

  it('the person who counted a bin may not approve it (SELF_APPROVAL)', async () => {
    await stock(ids.a1, 7);
    const count = await createCount([ids.a1]);
    await countBin(count, ids.a1, [{ itemId: ids.sku100, countedQty: 6 }], auth.manager);

    const p = problem(await approve(await getCount(count.id)), 403, 'SELF_APPROVAL');
    expect(p.detail).toContain('A-01');
    // Another approver can.
    countOf(await approve(await getCount(count.id), auth.admin));
    expect(await balance(ids.a1)).toEqual({ onHand: 6, allocated: 0 });
  });

  it('refuses a count below what is reserved and names the order', async () => {
    await stock(ids.a1, 5);
    const order = await created(
      '/orders',
      {
        orderNumber: 'SO-5001',
        customerId: ids.customer,
        warehouseId: ids.warehouse,
        lines: [{ itemId: ids.sku100, qty: 4 }],
      },
      auth.manager,
    );
    expect((await post(`/orders/${order.id}/allocate`, {}, auth.manager)).status).toBe(200);
    const count = await createCount([ids.a1]);
    await countBin(count, ids.a1, [{ itemId: ids.sku100, countedQty: 2 }]);

    const p = problem(await approve(await getCount(count.id)), 422, 'INSUFFICIENT_STOCK');
    expect(p.detail).toContain('SO-5001');
    expect(await balance(ids.a1)).toEqual({ onHand: 5, allocated: 4 });
  });

  it('checks bins: one open count per bin, countable types only, cancel frees them', async () => {
    const first = await createCount([ids.a1, ids.quarantine]);
    const busy = problem(
      await post(
        '/counts',
        { warehouseId: ids.warehouse, locationIds: [ids.a2, ids.a1] },
        auth.manager,
        null,
      ),
      422,
      'BIN_ALREADY_IN_COUNT',
    );
    expect(busy.detail).toContain('CC-0001');
    expect(busy.errors).toEqual([expect.objectContaining({ path: 'body.locationIds.1' })]);

    problem(
      await post(
        '/counts',
        { warehouseId: ids.warehouse, locationIds: [ids.staging] },
        auth.manager,
        null,
      ),
      422,
      'INVALID_LOCATION_TYPE',
    );
    problem(
      await post(
        '/counts',
        { warehouseId: ids.warehouse, locationIds: [ids.a1, ids.a1] },
        auth.manager,
        null,
      ),
      400,
      'VALIDATION_FAILED',
    );

    const cancelled = countOf(
      await post(`/counts/${first.id}/cancel`, { version: first.version }, auth.manager),
    );
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.bins.map((b) => b.status)).toEqual(['CANCELLED', 'CANCELLED']);
    const open = TaskListResponseSchema.parse((await get(`/tasks?countId=${first.id}`)).body);
    expect(open.data).toEqual([]);

    // The bins are free again; the number keeps counting up.
    expect((await createCount([ids.a1])).countNumber).toBe('CC-0002');
  });

  it('enforces the state machine and versions', async () => {
    await stock(ids.a1, 7);
    const count = await createCount([ids.a1]);
    problem(await approve(count), 422, 'COUNT_INVALID_STATE');
    problem(
      await post(`/counts/${count.id}/recount`, { version: count.version, locationIds: [ids.a1] }),
      422,
      'COUNT_INVALID_STATE',
    );
    await countBin(count, ids.a1, [{ itemId: ids.sku100, countedQty: 7 }]);
    problem(await approve(count), 409, 'STALE_VERSION'); // version moved on with REVIEW
    const closed = countOf(await approve(await getCount(count.id)));
    problem(
      await post(`/counts/${count.id}/cancel`, { version: closed.version }, auth.manager),
      422,
      'COUNT_INVALID_STATE',
    );
  });

  it('replays an approve with the same Idempotency-Key without posting twice', async () => {
    await stock(ids.a1, 7);
    const count = await createCount([ids.a1]);
    await countBin(count, ids.a1, [{ itemId: ids.sku100, countedQty: 5 }]);
    const review = await getCount(count.id);
    const key = newId();
    const first = await approve(review, auth.manager, key);
    const again = await approve(review, auth.manager, key);
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(await countVarianceLedger()).toHaveLength(1);
    expect(await balance(ids.a1)).toEqual({ onHand: 5, allocated: 0 });
  });

  it('two last bins submitted at once move the count to REVIEW exactly once', async () => {
    await stock(ids.a1, 3);
    await stock(ids.a2, 4);
    const count = await createCount([ids.a1, ids.a2]);
    const t1 = await countTask(count.id, ids.a1);
    const t2 = await countTask(count.id, ids.a2);
    const [r1, r2] = await Promise.all([
      submit(t1.id, ids.a1, [{ itemId: ids.sku100, countedQty: 3 }]),
      submit(t2.id, ids.a2, [{ itemId: ids.sku100, countedQty: 4 }]),
    ]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect((await getCount(count.id)).status).toBe('REVIEW');
    const reviews = await ctx.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(eq(auditLog.action, 'counts.count.review'));
    expect(reviews).toHaveLength(1);
  });

  it('parallel creates get different numbers', async () => {
    const results = await Promise.all(
      [ids.a1, ids.a2, ids.a3].map((bin) =>
        post('/counts', { warehouseId: ids.warehouse, locationIds: [bin] }, auth.manager, null),
      ),
    );
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    const numbers = results.map((r) => (r.body as { countNumber: string }).countNumber).sort();
    expect(numbers).toEqual(['CC-0001', 'CC-0002', 'CC-0003']);
  });

  it('enforces roles: operators count, managers create and approve, viewers only read', async () => {
    await stock(ids.a1, 7);
    problem(
      await post(
        '/counts',
        { warehouseId: ids.warehouse, locationIds: [ids.a1] },
        auth.operator,
        null,
      ),
      403,
      'FORBIDDEN',
    );
    const count = await createCount([ids.a1]);
    const task = await countTask(count.id, ids.a1);
    problem(await submit(task.id, ids.a1, [], auth.viewer), 403, 'FORBIDDEN');
    expect((await get(`/counts/${count.id}`, auth.viewer)).status).toBe(200);
    expect((await get(`/tasks?countId=${count.id}`, auth.viewer)).status).toBe(200);
    await countBin(count, ids.a1, [{ itemId: ids.sku100, countedQty: 7 }]);
    problem(await approve(await getCount(count.id), auth.operator), 403, 'FORBIDDEN');
  });

  it('keeps tenants apart', async () => {
    await stock(ids.a1, 7);
    const count = await createCount([ids.a1]);
    const task = await countTask(count.id, ids.a1);
    problem(await get(`/counts/${count.id}`, auth.other), 404, 'NOT_FOUND');
    problem(await submit(task.id, ids.a1, [], auth.other), 404, 'NOT_FOUND');
    problem(
      await post(
        '/counts',
        { warehouseId: ids.warehouse, locationIds: [ids.a2] },
        auth.other,
        null,
      ),
      422,
      'REFERENCE_NOT_FOUND',
    );
    const theirs = CountListResponseSchema.parse((await get('/counts', auth.other)).body);
    expect(theirs.data).toEqual([]);
  });
});
