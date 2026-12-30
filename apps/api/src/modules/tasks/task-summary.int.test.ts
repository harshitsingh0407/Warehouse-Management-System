import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { NextTaskResponseSchema, ProblemDetailsSchema, TaskSummarySchema } from '@wms/shared';
import {
  createIntegrationContext,
  createOrgWithUsers,
  signIn,
  TEST_DB_URL,
  truncateAll,
  type IntegrationContext,
} from '../../test/integration.js';

/**
 * GET /tasks/summary (Phase 8): the operator home screen. Counts per workable type, the
 * caller's own task in progress, permission filtering and tenant isolation.
 */
describe.skipIf(!TEST_DB_URL)('task summary (integration)', () => {
  let ctx: IntegrationContext;
  let app: ReturnType<IntegrationContext['app']>;
  const auth = { manager: '', operator: '', viewer: '', other: '' };
  const ids = { warehouse: '', bins: [] as string[] };

  beforeAll(() => {
    ctx = createIntegrationContext();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const get = (path: string, who: string) =>
    request(app).get(`/api/v1${path}`).set('Authorization', who);
  const post = (path: string, body: object, who: string) =>
    request(app).post(`/api/v1${path}`).set('Authorization', who).send(body);

  async function summary(who: string) {
    const res = await get('/tasks/summary', who);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return TaskSummarySchema.parse(res.body);
  }

  beforeEach(async () => {
    app = ctx.app();
    await truncateAll(ctx.db);
    await createOrgWithUsers(ctx.db, 'ACME', [
      { email: 'manager@acme.test', role: 'manager' },
      { email: 'operator@acme.test', role: 'operator' },
      { email: 'viewer@acme.test', role: 'viewer' },
    ]);
    await createOrgWithUsers(ctx.db, 'GLOBEX', [{ email: 'admin@globex.test', role: 'admin' }]);
    [auth.manager, auth.operator, auth.viewer, auth.other] = await Promise.all([
      signIn(app, 'manager@acme.test'),
      signIn(app, 'operator@acme.test'),
      signIn(app, 'viewer@acme.test'),
      signIn(app, 'admin@globex.test'),
    ]);

    const wh = await post('/warehouses', { code: 'MAIN', name: 'Main' }, auth.manager);
    expect(wh.status).toBe(201);
    ids.warehouse = (wh.body as { id: string }).id;
    ids.bins = [];
    for (const code of ['A-01', 'A-02', 'A-03']) {
      const res = await post(
        '/locations',
        { warehouseId: ids.warehouse, code, kind: 'BIN', type: 'STORAGE' },
        auth.manager,
      );
      expect(res.status).toBe(201);
      ids.bins.push((res.body as { id: string }).id);
    }
    // Three COUNT tasks waiting: the easiest way to put work in the queue.
    const count = await post(
      '/counts',
      { warehouseId: ids.warehouse, locationIds: ids.bins },
      auth.manager,
    );
    expect(count.status, JSON.stringify(count.body)).toBe(201);
  });

  it('lists every workable type in a fixed order, zeros included, and no task of mine yet', async () => {
    expect(await summary(auth.operator)).toEqual({
      types: [
        { type: 'PUTAWAY', open: 0, inProgress: 0, mine: 0 },
        { type: 'PICK', open: 0, inProgress: 0, mine: 0 },
        { type: 'COUNT', open: 3, inProgress: 0, mine: 0 },
      ],
      myTask: null,
    });
  });

  it('shows the task I took as mine, and as in progress (not mine) to others', async () => {
    const next = NextTaskResponseSchema.parse(
      (await post('/tasks/next', { type: 'COUNT' }, auth.operator)).body,
    );
    expect(next.task).not.toBeNull();

    const mine = await summary(auth.operator);
    expect(mine.types.find((t) => t.type === 'COUNT')).toEqual({
      type: 'COUNT',
      open: 2,
      inProgress: 1,
      mine: 1,
    });
    expect(mine.myTask).toMatchObject({ id: next.task!.id, status: 'IN_PROGRESS' });

    const theirs = await summary(auth.manager);
    expect(theirs.types.find((t) => t.type === 'COUNT')).toMatchObject({
      inProgress: 1,
      mine: 0,
    });
    expect(theirs.myTask).toBeNull();
  });

  it('refuses users who may not work any task (viewer)', async () => {
    const res = await get('/tasks/summary', auth.viewer);
    expect(res.status).toBe(403);
    expect(ProblemDetailsSchema.parse(res.body).code).toBe('FORBIDDEN');
  });

  it('never counts another tenant’s work', async () => {
    const other = await summary(auth.other);
    expect(other.types.find((t) => t.type === 'COUNT')).toEqual({
      type: 'COUNT',
      open: 0,
      inProgress: 0,
      mine: 0,
    });
  });
});
