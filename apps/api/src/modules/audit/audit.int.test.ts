import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditListResponseSchema } from '@wms/shared';
import {
  createIntegrationContext,
  createOrgWithUsers,
  signIn,
  TEST_DB_URL,
  truncateAll,
  type IntegrationContext,
} from '../../test/integration.js';

describe.skipIf(!TEST_DB_URL)('GET /audit (integration)', () => {
  let ctx: IntegrationContext;
  let app: ReturnType<IntegrationContext['app']>;
  let manager: string;
  let operator: string;
  let otherOrgAdmin: string;

  beforeAll(async () => {
    ctx = createIntegrationContext();
    await truncateAll(ctx.db);
    await createOrgWithUsers(ctx.db, 'ACME', [
      { email: 'manager@acme.test', role: 'manager', displayName: 'Mia Manager' },
      { email: 'operator@acme.test', role: 'operator' },
    ]);
    await createOrgWithUsers(ctx.db, 'GLOBEX', [{ email: 'admin@globex.test', role: 'admin' }]);
    app = ctx.app();
    // Each sign-in writes an auth.login.succeeded row for its own organization.
    manager = await signIn(app, 'manager@acme.test');
    operator = await signIn(app, 'operator@acme.test');
    otherOrgAdmin = await signIn(app, 'admin@globex.test');
    // A failed login for an unknown email has no organization: no tenant may see it.
    await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@acme.test', password: 'whatever-whatever' });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const get = (token: string, query = '') =>
    request(app).get(`/api/v1/audit${query}`).set('Authorization', token);

  it("shows only the caller's organization, newest first, with the actor's name", async () => {
    const res = await get(manager);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = AuditListResponseSchema.parse(res.body);
    expect(body.data.map((e) => e.actor?.email)).toEqual([
      'operator@acme.test',
      'manager@acme.test',
    ]);
    expect(body.data.every((e) => e.action === 'auth.login.succeeded')).toBe(true);
    expect(body.data[1]?.actor?.name).toBe('Mia Manager');

    const globex = AuditListResponseSchema.parse((await get(otherOrgAdmin)).body);
    expect(globex.data.map((e) => e.actor?.email)).toEqual(['admin@globex.test']);
  });

  it('filters by action prefix without treating _ or % as wildcards', async () => {
    expect((await get(manager, '?action=auth')).body.data).toHaveLength(2);
    expect((await get(manager, '?action=auth.login.succeeded')).body.data).toHaveLength(2);
    expect((await get(manager, '?action=inbound')).body.data).toHaveLength(0);
    expect((await get(manager, '?action=aut')).body.data).toHaveLength(0); // prefix = whole segments
    expect((await get(manager, '?action=auth%25')).status).toBe(400);
  });

  it('pages with an opaque cursor at microsecond precision', async () => {
    // Two rows in the same millisecond must not be skipped or repeated.
    const [org] = (
      await ctx.db.execute<{ id: string }>(sql`SELECT id FROM organizations WHERE code = 'ACME'`)
    ).rows;
    await ctx.db.execute(
      sql`INSERT INTO audit_log (id, org_id, action, created_at)
          VALUES (gen_random_uuid(), ${org?.id}, 'task.test.a', '2026-01-01 10:00:00.123401+00'),
                 (gen_random_uuid(), ${org?.id}, 'task.test.b', '2026-01-01 10:00:00.123402+00')`,
    );
    const first = AuditListResponseSchema.parse((await get(manager, '?limit=3')).body);
    expect(first.page.nextCursor).not.toBeNull();
    const second = AuditListResponseSchema.parse(
      (await get(manager, `?limit=3&cursor=${first.page.nextCursor}`)).body,
    );
    const all = [...first.data, ...second.data].map((e) => e.action);
    expect(all).toEqual([
      'auth.login.succeeded',
      'auth.login.succeeded',
      'task.test.b',
      'task.test.a',
    ]);
    expect(second.page.nextCursor).toBeNull();
    expect((await get(manager, '?cursor=garbage')).status).toBe(400);
  });

  it('needs audit:read: an operator gets 403', async () => {
    const res = await get(operator);
    expect(res.status).toBe(403);
  });
});
