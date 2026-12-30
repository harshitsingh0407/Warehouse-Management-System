import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, asc, eq } from 'drizzle-orm';
import {
  AsnListResponseSchema,
  AsnSchema,
  DiscrepancyReportSchema,
  ProblemDetailsSchema,
  ReconcileReportSchema,
  TaskListResponseSchema,
  TaskSchema,
  type Asn,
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
 * Inbound end to end on the real wms_test database: the demo story (ASN → check-in → receive
 * good + damaged → complete → putaway → auto-close), the ASN state machine, receiving rules,
 * voids, putaway suggestions and overrides, task claiming, idempotency, permissions, tenant
 * isolation, and concurrent receipts on one ASN.
 */
describe.skipIf(!TEST_DB_URL)('inbound and tasks (integration)', () => {
  let ctx: IntegrationContext;
  let app: ReturnType<IntegrationContext['app']>;
  const auth = { admin: '', manager: '', operator: '', viewer: '', other: '' };
  const ids = {
    warehouse: '',
    dock: '',
    quarantine: '',
    home: '', // A-01: home bin of SKU-100
    other: '', // A-02: another storage bin
    staging: '',
    sku100: '',
    sku200: '', // no home bin
    sku300: '', // never on the ASN
    supplier: '',
    customer: '',
    otherWarehouse: '', // GLOBEX tenant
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
  const patch = (path: string, body: object, who = auth.admin) =>
    request(app).patch(`/api/v1${path}`).set('Authorization', who).send(body);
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

  function asnOf(res: request.Response, status = 200): Asn {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return AsnSchema.parse(res.body);
  }

  function taskOf(res: request.Response): Task {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return TaskSchema.parse(res.body);
  }

  // ------------------------------------------------------------------ domain helpers

  const createAsn = async (
    lines: Array<{ itemId: string; expectedQty: number }> = [
      { itemId: ids.sku100, expectedQty: 10 },
    ],
    asnNumber = 'ASN-1001',
  ) =>
    asnOf(
      await post(
        '/asns',
        { asnNumber, supplierId: ids.supplier, warehouseId: ids.warehouse, lines },
        auth.manager,
        null,
      ),
      201,
    );

  const checkIn = (id: string, dockLocationId = ids.dock, who = auth.operator, key = newId()) =>
    post(
      `/asns/${id}/check-in`,
      { carrier: 'BlueDart', trailerNo: 'TR-88', dockLocationId },
      who,
      key,
    );

  const receive = (
    id: string,
    body: { itemId?: string; qty: number; condition?: 'GOOD' | 'DAMAGED' },
    key: string | null = newId(),
    who = auth.operator,
  ) => post(`/asns/${id}/receipts`, { itemId: ids.sku100, ...body }, who, key);

  const complete = (id: string, key = newId(), who = auth.operator) =>
    post(`/asns/${id}/complete`, {}, who, key);

  const completeTask = (
    id: string,
    body: { toLocationId: string; overrideReason?: string; note?: string },
    who = auth.operator,
    key: string | null = newId(),
  ) => post(`/tasks/${id}/complete`, body, who, key);

  /** An ASN checked in at DOCK-01. */
  async function arrivedAsn(lines?: Array<{ itemId: string; expectedQty: number }>) {
    const asn = await createAsn(lines);
    return asnOf(await checkIn(asn.id));
  }

  async function tasksOf(asnId: string): Promise<Task[]> {
    const res = await get(`/tasks?asnId=${asnId}&status=OPEN`);
    expect(res.status).toBe(200);
    return TaskListResponseSchema.parse(res.body).data;
  }

  async function onHand(locationId: string, itemId: string): Promise<number> {
    const [row] = await ctx.db
      .select({ onHand: inventoryBalances.onHand })
      .from(inventoryBalances)
      .where(
        and(eq(inventoryBalances.locationId, locationId), eq(inventoryBalances.itemId, itemId)),
      );
    return row?.onHand ?? 0;
  }

  async function reconcile() {
    const res = await get('/inventory/reconcile');
    return ReconcileReportSchema.parse(res.body);
  }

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
    ids.dock = await bin('DOCK-01', 'RECEIVING');
    ids.quarantine = await bin('QUARANTINE', 'QUARANTINE');
    ids.home = await bin('A-01', 'STORAGE');
    ids.other = await bin('A-02', 'STORAGE');
    ids.staging = await bin('STAGING', 'STAGING');
    ids.sku100 = (
      await created('/items', { sku: 'SKU-100', name: 'Drill', homeLocationId: ids.home })
    ).id;
    ids.sku200 = (await created('/items', { sku: 'SKU-200', name: 'Driver' })).id;
    ids.sku300 = (await created('/items', { sku: 'SKU-300', name: 'Gloves' })).id;
    ids.supplier = (
      await created('/partners', { type: 'SUPPLIER', code: 'ACME-TOOLS', name: 'Acme Tools' })
    ).id;
    ids.customer = (
      await created('/partners', { type: 'CUSTOMER', code: 'CUST-1', name: 'Bright Stores' })
    ).id;
    ids.otherWarehouse = (
      await created('/warehouses', { code: 'MAIN', name: 'Globex main' }, auth.other)
    ).id;
  });

  // ------------------------------------------------------------------ the demo story

  it('runs the demo story: ASN → check-in → 9 good + 1 damaged → complete → putaway → CLOSED', async () => {
    const asn = await createAsn();
    expect(asn).toMatchObject({
      status: 'OPEN',
      expectedTotal: 10,
      receivedTotal: 0,
      lineCount: 1,
    });

    const arrived = asnOf(await checkIn(asn.id));
    expect(arrived).toMatchObject({
      status: 'ARRIVED',
      carrier: 'BlueDart',
      trailerNo: 'TR-88',
      dockLocation: { code: 'DOCK-01' },
    });

    const r1 = asnOf(await receive(asn.id, { qty: 9 }), 201);
    expect(r1.status).toBe('RECEIVING');
    const r2 = asnOf(await receive(asn.id, { qty: 1, condition: 'DAMAGED' }), 201);
    expect(r2.lines[0]).toMatchObject({ expectedQty: 10, receivedGood: 9, receivedDamaged: 1 });
    expect(r2.receipts.map((r) => [r.qty, r.condition, r.location.code])).toEqual([
      [9, 'GOOD', 'DOCK-01'],
      [1, 'DAMAGED', 'QUARANTINE'],
    ]);
    expect(await onHand(ids.dock, ids.sku100)).toBe(9);
    expect(await onHand(ids.quarantine, ids.sku100)).toBe(1);

    const done = asnOf(await complete(asn.id));
    expect(done.status).toBe('RECEIVED');
    expect(done.tasks).toEqual({ open: 1, done: 0 });

    const report = DiscrepancyReportSchema.parse((await get(`/asns/${asn.id}/discrepancies`)).body);
    expect(report.clean).toBe(false);
    expect(report.lines[0]).toMatchObject({
      expected: 10,
      good: 9,
      damaged: 1,
      variance: 0,
      flags: ['DAMAGED'],
    });

    const [task] = await tasksOf(asn.id);
    expect(task).toMatchObject({
      type: 'PUTAWAY',
      qty: 9,
      fromLocation: { code: 'DOCK-01' },
      suggestedLocation: { code: 'A-01' },
      asn: { code: 'ASN-1001' },
    });

    const claimed = taskOf(await post(`/tasks/${task!.id}/claim`, {}, auth.operator, null));
    expect(claimed).toMatchObject({ status: 'IN_PROGRESS', assignedTo: { name: 'operator' } });
    const finished = taskOf(await completeTask(task!.id, { toLocationId: ids.home }));
    expect(finished).toMatchObject({
      status: 'DONE',
      toLocation: { code: 'A-01' },
      overrideReason: null,
    });

    expect(await onHand(ids.dock, ids.sku100)).toBe(0);
    expect(await onHand(ids.home, ids.sku100)).toBe(9);
    const closed = asnOf(await get(`/asns/${asn.id}`));
    expect(closed.status).toBe('CLOSED');
    expect(closed.closedAt).not.toBeNull();

    // The ledger tells the whole story, tagged with the ASN number.
    const ledger = await ctx.db
      .select({
        type: inventoryTransactions.type,
        qty: inventoryTransactions.qtyDelta,
        ref: inventoryTransactions.reference,
      })
      .from(inventoryTransactions)
      .orderBy(asc(inventoryTransactions.id));
    expect(ledger).toEqual([
      { type: 'RECEIPT', qty: 9, ref: 'ASN-1001' },
      { type: 'RECEIPT', qty: 1, ref: 'ASN-1001' },
      { type: 'MOVE', qty: -9, ref: 'ASN-1001' },
      { type: 'MOVE', qty: 9, ref: 'ASN-1001' },
    ]);
    expect((await reconcile()).ok).toBe(true);

    const actions = (await ctx.db.select({ a: auditLog.action }).from(auditLog)).map((r) => r.a);
    expect(actions).toEqual(
      expect.arrayContaining([
        'inbound.asn.created',
        'inbound.asn.checked_in',
        'inbound.asn.completed',
        'inbound.asn.closed',
      ]),
    );
  });

  // ------------------------------------------------------------------ permissions & tenancy

  it('enforces roles: managers plan, operators receive, viewers only read', async () => {
    problem(
      await post(
        '/asns',
        {
          asnNumber: 'ASN-1',
          supplierId: ids.supplier,
          warehouseId: ids.warehouse,
          lines: [{ itemId: ids.sku100, expectedQty: 1 }],
        },
        auth.operator,
        null,
      ),
      403,
      'FORBIDDEN',
    );
    const asn = await createAsn();
    problem(await checkIn(asn.id, ids.dock, auth.viewer), 403, 'FORBIDDEN');
    expect((await get(`/asns/${asn.id}`, auth.viewer)).status).toBe(200);
    expect((await get('/tasks', auth.viewer)).status).toBe(200);
  });

  it('isolates tenants: another organization sees 404, not the ASN or task', async () => {
    const asn = await arrivedAsn();
    await receive(asn.id, { qty: 3 });
    await complete(asn.id);
    const [task] = await tasksOf(asn.id);
    problem(await get(`/asns/${asn.id}`, auth.other), 404, 'NOT_FOUND');
    problem(await get(`/tasks/${task!.id}`, auth.other), 404, 'NOT_FOUND');
    problem(await receive(asn.id, { qty: 1 }, newId(), auth.other), 404, 'NOT_FOUND');
    expect(AsnListResponseSchema.parse((await get('/asns', auth.other)).body).data).toEqual([]);
  });

  // ------------------------------------------------------------------ create / edit / cancel

  it('validates ASN creation with field paths', async () => {
    const base = {
      asnNumber: 'ASN-9',
      supplierId: ids.supplier,
      warehouseId: ids.warehouse,
      lines: [{ itemId: ids.sku100, expectedQty: 5 }],
    };
    let p = problem(
      await post('/asns', { ...base, supplierId: ids.customer }, auth.manager, null),
      422,
      'BUSINESS_RULE_VIOLATION',
    );
    expect(p.errors?.[0]?.path).toBe('body.supplierId');
    p = problem(
      await post(
        '/asns',
        { ...base, lines: [{ itemId: newId(), expectedQty: 1 }] },
        auth.manager,
        null,
      ),
      422,
      'REFERENCE_NOT_FOUND',
    );
    expect(p.errors?.[0]?.path).toBe('body.lines.0.itemId');
    problem(
      await post('/asns', { ...base, warehouseId: ids.otherWarehouse }, auth.manager, null),
      422,
      'REFERENCE_NOT_FOUND',
    );
    p = problem(
      await post('/asns', { ...base, lines: [] }, auth.manager, null),
      400,
      'VALIDATION_FAILED',
    );
    expect(p.errors?.[0]?.path).toBe('body.lines');

    await createAsn(undefined, 'ASN-9');
    p = problem(await post('/asns', base, auth.manager, null), 409, 'DUPLICATE_CODE');
    expect(p.errors?.[0]?.path).toBe('body.asnNumber');
  });

  it('edits only while OPEN, with optimistic versions; cancels only while OPEN', async () => {
    const asn = await createAsn();
    const edited = asnOf(
      await patch(
        `/asns/${asn.id}`,
        {
          version: 1,
          lines: [
            { itemId: ids.sku100, expectedQty: 12 },
            { itemId: ids.sku200, expectedQty: 4 },
          ],
        },
        auth.manager,
      ),
    );
    expect(edited).toMatchObject({ version: 2, expectedTotal: 16, lineCount: 2 });
    problem(
      await patch(`/asns/${asn.id}`, { version: 1, notes: 'x' }, auth.manager),
      409,
      'STALE_VERSION',
    );

    const other = await createAsn(undefined, 'ASN-2');
    const cancelled = asnOf(
      await post(`/asns/${other.id}/cancel`, { version: 1 }, auth.manager, null),
    );
    expect(cancelled.status).toBe('CANCELLED');
    problem(await checkIn(other.id), 422, 'ASN_INVALID_STATE');

    const arrived = asnOf(await checkIn(asn.id));
    problem(
      await patch(`/asns/${asn.id}`, { version: arrived.version, notes: 'late' }, auth.manager),
      422,
      'ASN_INVALID_STATE',
    );
    problem(
      await post(`/asns/${asn.id}/cancel`, { version: arrived.version }, auth.manager, null),
      422,
      'ASN_INVALID_STATE',
    );
  });

  // ------------------------------------------------------------------ check-in & receiving rules

  it('checks in only at an active RECEIVING bin, and requires an Idempotency-Key', async () => {
    const asn = await createAsn();
    const p = problem(await checkIn(asn.id, ids.home), 422, 'INVALID_LOCATION_TYPE');
    expect(p.errors?.[0]?.path).toBe('body.dockLocationId');
    problem(
      await post(
        `/asns/${asn.id}/check-in`,
        { carrier: 'X', dockLocationId: ids.dock },
        auth.operator,
        null,
      ),
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
    );
    asnOf(await checkIn(asn.id));
    problem(await checkIn(asn.id), 422, 'ASN_INVALID_STATE');
  });

  it('refuses receiving before check-in and items that are not on the ASN', async () => {
    const asn = await createAsn();
    problem(await receive(asn.id, { qty: 1 }), 422, 'ASN_INVALID_STATE');
    await checkIn(asn.id);
    const p = problem(
      await receive(asn.id, { itemId: ids.sku300, qty: 1 }),
      422,
      'ITEM_NOT_ON_ASN',
    );
    expect(p.detail).toContain('SKU-300');
    expect(p.errors?.[0]?.path).toBe('body.itemId');
  });

  it('allows over-receipt and reports OVER and SHORT lines', async () => {
    const asn = await arrivedAsn([
      { itemId: ids.sku100, expectedQty: 10 },
      { itemId: ids.sku200, expectedQty: 5 },
    ]);
    await receive(asn.id, { qty: 12 });
    await receive(asn.id, { itemId: ids.sku200, qty: 3 });
    const report = DiscrepancyReportSchema.parse((await get(`/asns/${asn.id}/discrepancies`)).body);
    expect(report.lines.map((l) => [l.sku, l.variance, l.flags])).toEqual([
      ['SKU-100', 2, ['OVER']],
      ['SKU-200', -2, ['SHORT']],
    ]);
    expect(report.totals).toEqual({ expected: 15, good: 15, damaged: 0 });
  });

  it('replays a retried receipt instead of posting it twice', async () => {
    const asn = await arrivedAsn();
    const key = newId();
    const first = await receive(asn.id, { qty: 4 }, key);
    const second = await receive(asn.id, { qty: 4 }, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(await onHand(ids.dock, ids.sku100)).toBe(4);
    problem(await receive(asn.id, { qty: 5 }, key), 422, 'IDEMPOTENCY_KEY_REUSED');
  });

  it('keeps receipts exact when ten operators post on the same ASN at once', async () => {
    const asn = await arrivedAsn();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => receive(asn.id, { qty: 1 })),
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    expect(await onHand(ids.dock, ids.sku100)).toBe(10);
    const running = await ctx.db
      .select({ after: inventoryTransactions.balanceAfter })
      .from(inventoryTransactions)
      .orderBy(asc(inventoryTransactions.balanceAfter));
    expect(running.map((r) => r.after)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const final = asnOf(await get(`/asns/${asn.id}`));
    expect(final.receivedTotal).toBe(10);
    expect((await reconcile()).ok).toBe(true);
  });

  it('voids a mis-scanned receipt with an opposite movement, never by editing history', async () => {
    const asn = await arrivedAsn();
    const after = asnOf(await receive(asn.id, { qty: 5 }), 201);
    const line = after.receipts[0]!;
    const voided = asnOf(await post(`/asns/${asn.id}/receipts/${line.id}/void`, {}, auth.operator));
    expect(voided.receipts[0]).toMatchObject({ voidedBy: 'operator' });
    expect(voided.lines[0]?.receivedGood).toBe(0);
    expect(await onHand(ids.dock, ids.sku100)).toBe(0);
    expect(await ctx.db.select().from(inventoryTransactions)).toHaveLength(2);
    problem(
      await post(`/asns/${asn.id}/receipts/${line.id}/void`, {}, auth.operator),
      422,
      'BUSINESS_RULE_VIOLATION',
    );

    // Stock already moved away from the dock → the void can't take it back.
    const again = asnOf(await receive(asn.id, { qty: 3 }), 201);
    await post(
      '/inventory/moves',
      { fromLocationId: ids.dock, toLocationId: ids.other, itemId: ids.sku100, qty: 3 },
      auth.operator,
    );
    problem(
      await post(`/asns/${asn.id}/receipts/${again.receipts[1]!.id}/void`, {}, auth.operator),
      422,
      'INSUFFICIENT_STOCK',
    );
  });

  it('lets only the receiver or a supervisor void a receipt line (Phase 10)', async () => {
    const asn = await arrivedAsn();
    const byManager = asnOf(await receive(asn.id, { qty: 2 }, newId(), auth.manager), 201);
    const line = byManager.receipts[0]!;
    // The operator didn't receive it and has no inbound:manage → 403, stock untouched.
    problem(
      await post(`/asns/${asn.id}/receipts/${line.id}/void`, {}, auth.operator),
      403,
      'FORBIDDEN',
    );
    expect(await onHand(ids.dock, ids.sku100)).toBe(2);
    // An operator's own line: the manager (inbound:manage) may void it.
    const byOperator = asnOf(await receive(asn.id, { qty: 1 }), 201);
    const own = byOperator.receipts.find((r) => r.id !== line.id)!;
    asnOf(await post(`/asns/${asn.id}/receipts/${own.id}/void`, {}, auth.manager));
    expect(await onHand(ids.dock, ids.sku100)).toBe(2);
  });

  it('closes straight away when nothing good arrived, and cannot complete twice', async () => {
    const asn = await arrivedAsn();
    await receive(asn.id, { qty: 2, condition: 'DAMAGED' });
    const done = asnOf(await complete(asn.id));
    expect(done.status).toBe('CLOSED');
    expect(done.tasks).toEqual({ open: 0, done: 0 });
    problem(await complete(asn.id), 422, 'ASN_INVALID_STATE');
    problem(await receive(asn.id, { qty: 1 }), 422, 'ASN_INVALID_STATE');
  });

  // ------------------------------------------------------------------ putaway

  it('needs a reason to override the suggested bin, and audits the override', async () => {
    const asn = await arrivedAsn();
    await receive(asn.id, { qty: 6 });
    await complete(asn.id);
    const [task] = await tasksOf(asn.id);

    let p = problem(
      await completeTask(task!.id, { toLocationId: ids.other }),
      400,
      'OVERRIDE_REASON_REQUIRED',
    );
    expect(p.detail).toContain('A-01');
    p = problem(
      await completeTask(task!.id, { toLocationId: ids.quarantine }),
      422,
      'INVALID_LOCATION_TYPE',
    );
    expect(p.errors?.[0]?.path).toBe('body.toLocationId');
    problem(
      await completeTask(task!.id, { toLocationId: ids.other, overrideReason: 'OTHER' }),
      400,
      'VALIDATION_FAILED',
    );

    const done = taskOf(
      await completeTask(task!.id, { toLocationId: ids.other, overrideReason: 'BIN_FULL' }),
    );
    expect(done).toMatchObject({ toLocation: { code: 'A-02' }, overrideReason: 'BIN_FULL' });
    expect(await onHand(ids.other, ids.sku100)).toBe(6);
    const [audit] = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'task.putaway.overridden'));
    expect(audit?.details).toMatchObject({ to: 'A-02', reason: 'BIN_FULL' });
    problem(await completeTask(task!.id, { toLocationId: ids.home }), 422, 'TASK_INVALID_STATE');
  });

  it('suggests nothing for an item without a home bin; any storage bin needs no reason', async () => {
    const asn = await arrivedAsn([{ itemId: ids.sku200, expectedQty: 2 }]);
    await receive(asn.id, { itemId: ids.sku200, qty: 2 });
    await complete(asn.id);
    const [task] = await tasksOf(asn.id);
    expect(task?.suggestedLocation).toBeNull();
    expect(
      taskOf(await completeTask(task!.id, { toLocationId: ids.other })).overrideReason,
    ).toBeNull();
  });

  it('lets one operator own a task; release hands it back; managers can release anyone', async () => {
    const asn = await arrivedAsn();
    await receive(asn.id, { qty: 1 });
    await complete(asn.id);
    const [task] = await tasksOf(asn.id);

    taskOf(await post(`/tasks/${task!.id}/claim`, {}, auth.operator, null));
    taskOf(await post(`/tasks/${task!.id}/claim`, {}, auth.operator, null)); // twice is fine
    problem(
      await post(`/tasks/${task!.id}/claim`, {}, auth.manager, null),
      409,
      'TASK_NOT_ASSIGNED',
    );
    problem(
      await completeTask(task!.id, { toLocationId: ids.home }, auth.manager),
      409,
      'TASK_NOT_ASSIGNED',
    );

    const mine = TaskListResponseSchema.parse((await get('/tasks?mine=true', auth.operator)).body);
    expect(mine.data.map((t) => t.id)).toEqual([task!.id]);

    const released = taskOf(await post(`/tasks/${task!.id}/release`, {}, auth.manager, null));
    expect(released).toMatchObject({ status: 'OPEN', assignedTo: null });
  });

  it('closes the ASN only when its last putaway task is done', async () => {
    const asn = await arrivedAsn([
      { itemId: ids.sku100, expectedQty: 2 },
      { itemId: ids.sku200, expectedQty: 2 },
    ]);
    await receive(asn.id, { qty: 2 });
    await receive(asn.id, { itemId: ids.sku200, qty: 2 });
    await complete(asn.id);
    const tasks = await tasksOf(asn.id);
    expect(tasks).toHaveLength(2);

    const drill = tasks.find((t) => t.sku === 'SKU-100')!;
    const driver = tasks.find((t) => t.sku === 'SKU-200')!;
    await completeTask(drill.id, { toLocationId: ids.home });
    expect(asnOf(await get(`/asns/${asn.id}`)).status).toBe('RECEIVED');
    await completeTask(driver.id, { toLocationId: ids.other });
    const closed = asnOf(await get(`/asns/${asn.id}`));
    expect(closed).toMatchObject({ status: 'CLOSED', tasks: { open: 0, done: 2 } });
  });

  it('closes the ASN exactly once when its last two tasks finish at the same moment', async () => {
    const asn = await arrivedAsn([
      { itemId: ids.sku100, expectedQty: 1 },
      { itemId: ids.sku200, expectedQty: 1 },
    ]);
    await receive(asn.id, { qty: 1 });
    await receive(asn.id, { itemId: ids.sku200, qty: 1 });
    await complete(asn.id);
    const [t1, t2] = await tasksOf(asn.id);
    const results = await Promise.all([
      completeTask(t1!.id, { toLocationId: t1!.suggestedLocation?.id ?? ids.other }, auth.operator),
      completeTask(t2!.id, { toLocationId: t2!.suggestedLocation?.id ?? ids.other }, auth.manager),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(asnOf(await get(`/asns/${asn.id}`)).status).toBe('CLOSED');
    const closes = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'inbound.asn.closed'));
    expect(closes).toHaveLength(1);
    expect((await reconcile()).ok).toBe(true);
  });

  // ------------------------------------------------------------------ lists

  it('lists ASNs newest first with status filter, search and keyset paging', async () => {
    for (const n of ['ASN-1', 'ASN-2', 'ASN-3']) await createAsn(undefined, n);
    const page1 = AsnListResponseSchema.parse((await get('/asns?limit=2')).body);
    expect(page1.data.map((a) => a.asnNumber)).toEqual(['ASN-3', 'ASN-2']);
    const page2 = AsnListResponseSchema.parse(
      (await get(`/asns?limit=2&cursor=${page1.page.nextCursor}`)).body,
    );
    expect(page2.data.map((a) => a.asnNumber)).toEqual(['ASN-1']);
    expect(page2.page.nextCursor).toBeNull();

    await checkIn(page1.data[0]!.id);
    const arrived = AsnListResponseSchema.parse((await get('/asns?status=ARRIVED')).body);
    expect(arrived.data.map((a) => a.asnNumber)).toEqual(['ASN-3']);
    const search = AsnListResponseSchema.parse((await get('/asns?q=acme')).body);
    expect(search.data).toHaveLength(3);
    problem(await get('/asns?cursor=nope'), 400, 'VALIDATION_FAILED');
  });
});
