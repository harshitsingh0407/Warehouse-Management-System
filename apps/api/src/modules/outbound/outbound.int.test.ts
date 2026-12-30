import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, asc, eq } from 'drizzle-orm';
import {
  NextTaskResponseSchema,
  OrderListResponseSchema,
  OrderSchema,
  PackingSlipSchema,
  ProblemDetailsSchema,
  ReconcileReportSchema,
  TaskListResponseSchema,
  TaskSchema,
  type Order,
  type Task,
} from '@wms/shared';
import {
  allocations,
  auditLog,
  inventoryBalances,
  inventoryTransactions,
} from '../../db/schema/index.js';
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
 * Outbound end to end on the real wms_test database: the demo story (SO-5001 → allocate →
 * release → pick to staging → ship → packing slip), the order state machine, the allocation
 * strategy, partial allocation, reservations protecting stock, racing allocations, cancel,
 * scan checks on picks, the SKIP LOCKED work queue, idempotency, permissions and tenants.
 */
describe.skipIf(!TEST_DB_URL)('outbound (integration)', () => {
  let ctx: IntegrationContext;
  let app: ReturnType<IntegrationContext['app']>;
  const auth = { admin: '', manager: '', operator: '', viewer: '', other: '' };
  const ids = {
    warehouse: '',
    home: '', // A-01: home bin of SKU-100
    other: '', // A-02: another storage bin
    staging: '',
    dock: '',
    sku100: '',
    sku200: '',
    supplier: '',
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

  function orderOf(res: request.Response, status = 200): Order {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return OrderSchema.parse(res.body);
  }

  function taskOf(res: request.Response): Task {
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return TaskSchema.parse(res.body);
  }

  // ------------------------------------------------------------------ domain helpers

  /** Put stock on a shelf the way a manager would: an adjustment. */
  async function stock(locationId: string, qtyDelta: number, itemId = ids.sku100) {
    const res = await post(
      '/inventory/adjustments',
      { locationId, itemId, qtyDelta, reason: 'FOUND' },
      auth.manager,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }

  const createOrder = async (
    lines: Array<{ itemId: string; qty: number }> = [{ itemId: ids.sku100, qty: 2 }],
    orderNumber = 'SO-5001',
  ) =>
    orderOf(
      await post(
        '/orders',
        { orderNumber, customerId: ids.customer, warehouseId: ids.warehouse, lines },
        auth.manager,
        null,
      ),
      201,
    );

  const allocate = (id: string, key = newId(), who = auth.manager) =>
    post(`/orders/${id}/allocate`, {}, who, key);
  const release = (id: string, key = newId(), who = auth.manager) =>
    post(`/orders/${id}/release`, {}, who, key);
  const ship = (id: string, who = auth.operator, key = newId()) =>
    post(`/orders/${id}/ship`, { carrier: 'BlueDart', trackingNo: 'BD123' }, who, key);
  const pick = (
    taskId: string,
    body: { scannedLocationId: string; scannedItemId: string },
    who = auth.operator,
  ) => post(`/tasks/${taskId}/complete`, body, who);

  async function pickTasks(orderId: string): Promise<Task[]> {
    const res = await get(`/tasks?orderId=${orderId}`);
    expect(res.status).toBe(200);
    return TaskListResponseSchema.parse(res.body).data;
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

  /** Allocated, released and picked: an order with its pick tasks ready. */
  async function releasedOrder(qty = 2, orderNumber = 'SO-5001') {
    const order = await createOrder([{ itemId: ids.sku100, qty }], orderNumber);
    orderOf(await allocate(order.id));
    return orderOf(await release(order.id));
  }

  beforeEach(async () => {
    app = ctx.app();
    await truncateAll(ctx.db);
    await createOrgWithUsers(ctx.db, 'ACME', [
      { email: 'admin@acme.test', role: 'admin' },
      { email: 'manager@acme.test', role: 'manager' },
      { email: 'operator@acme.test', role: 'operator' },
      { email: 'viewer@acme.test', role: 'viewer' },
      // Extra pickers for the work-queue test (signed in only there).
      { email: 'op1@acme.test', role: 'operator' },
      { email: 'op2@acme.test', role: 'operator' },
      { email: 'op3@acme.test', role: 'operator' },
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
    ids.home = await bin('A-01', 'STORAGE');
    ids.other = await bin('A-02', 'STORAGE');
    ids.staging = await bin('STAGING', 'STAGING');
    ids.sku100 = (
      await created('/items', { sku: 'SKU-100', name: 'Drill', homeLocationId: ids.home })
    ).id;
    ids.sku200 = (await created('/items', { sku: 'SKU-200', name: 'Driver' })).id;
    ids.supplier = (
      await created('/partners', { type: 'SUPPLIER', code: 'ACME-TOOLS', name: 'Acme Tools' })
    ).id;
    ids.customer = (
      await created('/partners', {
        type: 'CUSTOMER',
        code: 'CUST-1001',
        name: 'Bright Hardware',
        addressLine1: '45 Market Road',
        city: 'Mumbai',
        postalCode: '400001',
        country: 'IN',
      })
    ).id;
  });

  // ------------------------------------------------------------------ the demo story

  it('runs the demo story: SO-5001 → allocate → release → pick → PICKED → ship → slip', async () => {
    await stock(ids.home, 9);
    const order = await createOrder();
    expect(order).toMatchObject({ status: 'OPEN', orderedTotal: 2, allocatedTotal: 0 });

    // Allocate: a reservation, no movement.
    const allocated = orderOf(await allocate(order.id));
    expect(allocated.status).toBe('ALLOCATED');
    expect(allocated.allocations.map((a) => [a.location.code, a.qty, a.status])).toEqual([
      ['A-01', 2, 'ACTIVE'],
    ]);
    expect(await balance(ids.home)).toEqual({ onHand: 9, allocated: 2 });

    // Release: one PICK task per reservation, destination STAGING.
    const released = orderOf(await release(order.id));
    expect(released).toMatchObject({ status: 'PICKING', tasks: { open: 1, done: 0 } });
    const [task] = await pickTasks(order.id);
    expect(task).toMatchObject({
      type: 'PICK',
      status: 'OPEN',
      qty: 2,
      fromLocation: { code: 'A-01' },
      suggestedLocation: { code: 'STAGING' },
      order: { code: 'SO-5001' },
    });

    // The operator asks for work and gets it.
    const next = NextTaskResponseSchema.parse(
      (await post('/tasks/next', {}, auth.operator, null)).body,
    );
    expect(next.task).toMatchObject({ id: task!.id, status: 'IN_PROGRESS' });

    // Wrong bin, wrong item: refused, nothing moves.
    problem(
      await pick(task!.id, { scannedLocationId: ids.other, scannedItemId: ids.sku100 }),
      422,
      'WRONG_LOCATION',
    );
    problem(
      await pick(task!.id, { scannedLocationId: ids.home, scannedItemId: ids.sku200 }),
      422,
      'WRONG_ITEM',
    );
    expect(await balance(ids.home)).toEqual({ onHand: 9, allocated: 2 });

    // Right bin, right item: units and reservation move to staging.
    const done = taskOf(
      await pick(task!.id, { scannedLocationId: ids.home, scannedItemId: ids.sku100 }),
    );
    expect(done).toMatchObject({ status: 'DONE', toLocation: { code: 'STAGING' } });
    expect(await balance(ids.home)).toEqual({ onHand: 7, allocated: 0 });
    expect(await balance(ids.staging)).toEqual({ onHand: 2, allocated: 2 });
    const picked = orderOf(await get(`/orders/${order.id}`));
    expect(picked.status).toBe('PICKED');
    expect(picked.lines[0]).toMatchObject({
      orderedQty: 2,
      allocatedQty: 2,
      pickedQty: 2,
      shippedQty: 0,
    });

    // Ship: the staged units leave.
    const shipped = orderOf(await ship(order.id));
    expect(shipped).toMatchObject({
      status: 'SHIPPED',
      shipment: { carrier: 'BlueDart', trackingNo: 'BD123' },
    });
    expect(shipped.lines[0]?.shippedQty).toBe(2);
    expect(await balance(ids.staging)).toEqual({ onHand: 0, allocated: 0 });

    // Ledger: PICK (−2 A-01, +2 STAGING) and SHIP (−2 STAGING), all referencing the order.
    const ledger = await ctx.db
      .select({ type: inventoryTransactions.type, qty: inventoryTransactions.qtyDelta })
      .from(inventoryTransactions)
      .where(eq(inventoryTransactions.reference, 'SO-5001'))
      .orderBy(asc(inventoryTransactions.id));
    expect(ledger.map((l) => `${l.type}${l.qty}`).sort()).toEqual(['PICK-2', 'PICK2', 'SHIP-2']);

    const slip = PackingSlipSchema.parse((await get(`/orders/${order.id}/packing-slip`)).body);
    expect(slip).toMatchObject({
      orderNumber: 'SO-5001',
      customer: { code: 'CUST-1001', address: ['45 Market Road', '400001 Mumbai', 'IN'] },
      totals: { ordered: 2, shipped: 2 },
    });
    expect(slip.lines[0]).toMatchObject({ sku: 'SKU-100', ordered: 2, shipped: 2, short: 0 });

    const report = ReconcileReportSchema.parse((await get('/inventory/reconcile')).body);
    expect(report.ok).toBe(true);
    const actions = (await ctx.db.select({ action: auditLog.action }).from(auditLog)).map(
      (a) => a.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining([
        'outbound.order.created',
        'outbound.order.allocated',
        'outbound.order.released',
        'outbound.order.picked',
        'outbound.order.shipped',
      ]),
    );
  });

  // ------------------------------------------------------------------ access

  it('lets everyone read, managers plan and operators pick and ship', async () => {
    await stock(ids.home, 5);
    const order = await createOrder();
    expect((await get(`/orders/${order.id}`, auth.viewer)).status).toBe(200);
    expect(
      OrderListResponseSchema.parse((await get('/orders', auth.viewer)).body).data,
    ).toHaveLength(1);

    problem(
      await post(
        '/orders',
        { orderNumber: 'SO-2', customerId: ids.customer, warehouseId: ids.warehouse, lines: [] },
        auth.operator,
        null,
      ),
      403,
      'FORBIDDEN',
    );
    problem(await allocate(order.id, newId(), auth.operator), 403, 'FORBIDDEN');
    orderOf(await allocate(order.id));
    orderOf(await release(order.id));
    const [task] = await pickTasks(order.id);
    problem(
      await pick(task!.id, { scannedLocationId: ids.home, scannedItemId: ids.sku100 }, auth.viewer),
      403,
      'FORBIDDEN',
    );
    taskOf(await pick(task!.id, { scannedLocationId: ids.home, scannedItemId: ids.sku100 }));
    problem(await ship(order.id, auth.viewer), 403, 'FORBIDDEN');
    orderOf(await ship(order.id, auth.operator));
  });

  it('keeps tenants apart', async () => {
    const order = await createOrder();
    problem(await get(`/orders/${order.id}`, auth.other), 404, 'NOT_FOUND');
    problem(await allocate(order.id, newId(), auth.other), 404, 'NOT_FOUND');
    expect(OrderListResponseSchema.parse((await get('/orders', auth.other)).body).data).toEqual([]);
  });

  it('validates the customer and the order number', async () => {
    const bad = problem(
      await post(
        '/orders',
        {
          orderNumber: 'SO-9',
          customerId: ids.supplier,
          warehouseId: ids.warehouse,
          lines: [{ itemId: ids.sku100, qty: 1 }],
        },
        auth.manager,
        null,
      ),
      422,
      'BUSINESS_RULE_VIOLATION',
    );
    expect(bad.errors?.[0]?.path).toBe('body.customerId');
    await createOrder();
    problem(
      await post(
        '/orders',
        {
          orderNumber: 'SO-5001',
          customerId: ids.customer,
          warehouseId: ids.warehouse,
          lines: [{ itemId: ids.sku100, qty: 1 }],
        },
        auth.manager,
        null,
      ),
      409,
      'DUPLICATE_CODE',
    );
  });

  // ------------------------------------------------------------------ allocation

  it('reserves from the home bin first, then in walking (path) order', async () => {
    await stock(ids.other, 5);
    await stock(ids.home, 1);
    const order = await createOrder([{ itemId: ids.sku100, qty: 3 }]);
    const allocated = orderOf(await allocate(order.id));
    expect(allocated.allocations.map((a) => [a.location.code, a.qty])).toEqual([
      ['A-01', 1],
      ['A-02', 2],
    ]);
    expect(await balance(ids.home)).toEqual({ onHand: 1, allocated: 1 });
    expect(await balance(ids.other)).toEqual({ onHand: 5, allocated: 2 });
  });

  it('refuses to allocate when nothing is available, and ignores non-storage bins', async () => {
    await stock(ids.dock, 10); // on the dock = not yet put away = not allocatable
    const order = await createOrder();
    const p = problem(await allocate(order.id), 422, 'NOTHING_TO_ALLOCATE');
    expect(p.detail).toContain('Receive stock first');
    expect(orderOf(await get(`/orders/${order.id}`)).status).toBe('OPEN');
  });

  it('allocates partially, re-allocates when stock arrives, or releases as is', async () => {
    await stock(ids.other, 1);
    const order = await createOrder([{ itemId: ids.sku100, qty: 3 }]);
    const partial = orderOf(await allocate(order.id));
    expect(partial).toMatchObject({ status: 'PARTIALLY_ALLOCATED', allocatedTotal: 1 });

    problem(await allocate(order.id), 422, 'NOTHING_TO_ALLOCATE');
    await stock(ids.home, 5);
    const full = orderOf(await allocate(order.id));
    expect(full).toMatchObject({ status: 'ALLOCATED', allocatedTotal: 3 });

    // A second order that can only be partly served ships what there is.
    const short = await createOrder([{ itemId: ids.sku100, qty: 10 }], 'SO-5002');
    expect(orderOf(await allocate(short.id))).toMatchObject({
      status: 'PARTIALLY_ALLOCATED',
      allocatedTotal: 3, // 6 on hand − 3 reserved for SO-5001
    });
    orderOf(await release(short.id));
    for (const t of await pickTasks(short.id)) {
      taskOf(await pick(t.id, { scannedLocationId: t.fromLocation.id, scannedItemId: ids.sku100 }));
    }
    orderOf(await ship(short.id));
    const slip = PackingSlipSchema.parse((await get(`/orders/${short.id}/packing-slip`)).body);
    expect(slip.lines[0]).toMatchObject({ ordered: 10, shipped: 3, short: 7 });
  });

  it('protects reserved units from moves and adjustments', async () => {
    await stock(ids.home, 2);
    const order = await createOrder();
    orderOf(await allocate(order.id));
    problem(
      await post(
        '/inventory/moves',
        { itemId: ids.sku100, fromLocationId: ids.home, toLocationId: ids.other, qty: 1 },
        auth.operator,
      ),
      422,
      'INSUFFICIENT_STOCK',
    );
    problem(
      await post(
        '/inventory/adjustments',
        { locationId: ids.home, itemId: ids.sku100, qtyDelta: -1, reason: 'LOST' },
        auth.manager,
      ),
      422,
      'INSUFFICIENT_STOCK',
    );
  });

  it('never over-allocates when orders race for the last units', async () => {
    await stock(ids.home, 5);
    const orders = await Promise.all(
      ['SO-1', 'SO-2', 'SO-3'].map((n) => createOrder([{ itemId: ids.sku100, qty: 3 }], n)),
    );
    const results = await Promise.all(orders.map((o) => allocate(o.id)));
    const ok = results.filter((r) => r.status === 200).map((r) => OrderSchema.parse(r.body));
    const reserved = ok.reduce((n, o) => n + o.allocatedTotal, 0);
    expect(reserved).toBe(5);
    for (const r of results.filter((r) => r.status !== 200)) {
      expect(ProblemDetailsSchema.parse(r.body).code).toBe('NOTHING_TO_ALLOCATE');
    }
    expect(await balance(ids.home)).toEqual({ onHand: 5, allocated: 5 });
    const rows = await ctx.db.select({ qty: allocations.qty }).from(allocations);
    expect(rows.reduce((n, r) => n + r.qty, 0)).toBe(5);
  });

  it('replays an allocation with the same Idempotency-Key instead of reserving twice', async () => {
    await stock(ids.home, 9);
    const order = await createOrder();
    const key = newId();
    const first = await allocate(order.id, key);
    const second = await allocate(order.id, key);
    expect(second.status).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(await balance(ids.home)).toEqual({ onHand: 9, allocated: 2 });
  });

  // ------------------------------------------------------------------ cancel

  it('cancels before picking and gives the reservations back', async () => {
    await stock(ids.home, 5);
    const order = await createOrder();
    const allocated = orderOf(await allocate(order.id));
    const cancelled = orderOf(
      await post(`/orders/${order.id}/cancel`, { version: allocated.version }, auth.manager),
    );
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.allocations.map((a) => a.status)).toEqual(['RELEASED']);
    expect(cancelled.allocatedTotal).toBe(0);
    expect(await balance(ids.home)).toEqual({ onHand: 5, allocated: 0 });

    await stock(ids.home, 2);
    const other = await releasedOrder(2, 'SO-5002');
    problem(
      await post(`/orders/${other.id}/cancel`, { version: other.version }, auth.manager),
      422,
      'ORDER_INVALID_STATE',
    );
  });

  // ------------------------------------------------------------------ picking

  it('marks the order PICKED only with the last pick, and ships only when picked', async () => {
    await stock(ids.home, 1);
    await stock(ids.other, 5);
    const order = await releasedOrder(3); // 1 from A-01 + 2 from A-02
    const tasks = await pickTasks(order.id);
    expect(tasks).toHaveLength(2);
    problem(await ship(order.id), 422, 'ORDER_INVALID_STATE');

    const [first, second] = tasks;
    taskOf(
      await pick(first!.id, {
        scannedLocationId: first!.fromLocation.id,
        scannedItemId: ids.sku100,
      }),
    );
    expect(orderOf(await get(`/orders/${order.id}`)).status).toBe('PICKING');
    taskOf(
      await pick(second!.id, {
        scannedLocationId: second!.fromLocation.id,
        scannedItemId: ids.sku100,
      }),
    );
    expect(orderOf(await get(`/orders/${order.id}`)).status).toBe('PICKED');
    expect(await balance(ids.staging)).toEqual({ onHand: 3, allocated: 3 });
  });

  it('keeps a claimed pick for its picker; a manager can give it back', async () => {
    await stock(ids.home, 2);
    const order = await releasedOrder();
    const [task] = await pickTasks(order.id);
    taskOf(await post(`/tasks/${task!.id}/claim`, {}, auth.operator, null));
    problem(
      await pick(
        task!.id,
        { scannedLocationId: ids.home, scannedItemId: ids.sku100 },
        auth.manager,
      ),
      409,
      'TASK_NOT_ASSIGNED',
    );
    const released = taskOf(await post(`/tasks/${task!.id}/release`, {}, auth.manager, null));
    expect(released).toMatchObject({ status: 'OPEN', assignedTo: null });
  });

  it('hands out different tasks to pickers asking at the same moment (SKIP LOCKED)', async () => {
    await stock(ids.home, 4);
    for (const n of ['SO-1', 'SO-2', 'SO-3', 'SO-4']) {
      const o = await createOrder([{ itemId: ids.sku100, qty: 1 }], n);
      orderOf(await allocate(o.id));
      orderOf(await release(o.id));
    }
    const pickers = [
      auth.operator,
      ...(await Promise.all(['op1', 'op2', 'op3'].map((u) => signIn(app, `${u}@acme.test`)))),
    ];
    const answers = await Promise.all(pickers.map((who) => post('/tasks/next', {}, who, null)));
    const tasks = answers.map((r) => NextTaskResponseSchema.parse(r.body).task);
    const taskIds = tasks.map((t) => t?.id);
    expect(new Set(taskIds).size).toBe(4);
    expect(tasks.every((t) => t?.status === 'IN_PROGRESS')).toBe(true);
    expect(new Set(tasks.map((t) => t?.assignedTo?.id)).size).toBe(4);

    // Asking again returns the task you already have; a fifth ask finds nothing left.
    const again = NextTaskResponseSchema.parse(
      (await post('/tasks/next', {}, auth.operator, null)).body,
    );
    expect(again.task?.id).toBe(taskIds[0]);
    const none = NextTaskResponseSchema.parse(
      (await post('/tasks/next', { type: 'PICK' }, auth.manager, null)).body,
    );
    expect(none.task).toBeNull();
  });
});
