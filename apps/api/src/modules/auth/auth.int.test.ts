import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { AuthResponseSchema, MemberListResponseSchema } from '@wms/shared';
import { auditLog, refreshTokens, users } from '../../db/schema/index.js';
import {
  createIntegrationContext,
  createOrgWithUsers,
  TEST_DB_URL,
  truncateAll,
  type IntegrationContext,
} from '../../test/integration.js';
import { REFRESH_COOKIE } from './auth.controller.js';

/**
 * End-to-end auth tests against the REAL wms_test database (migrated by global-setup).
 * They exercise every layer: HTTP → validation → service → repository → PostgreSQL → back.
 */
const PASSWORD = 'correct horse battery staple';

/** Extract "wms_rt=<value>" from a Set-Cookie response header. */
function refreshCookie(res: request.Response): string {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const cookie = raw?.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  if (!cookie) throw new Error('no refresh cookie in response');
  return cookie.split(';')[0] ?? '';
}

describe.skipIf(!TEST_DB_URL)('auth (integration)', () => {
  let ctx: IntegrationContext;
  let orgId: string;

  beforeEach(async () => {
    ctx ??= createIntegrationContext();
    await truncateAll(ctx.db);
    ({ orgId } = await createOrgWithUsers(ctx.db, 'ACME', [
      { email: 'admin@acme.test', role: 'admin', displayName: 'Ada Admin' },
      { email: 'viewer@acme.test', role: 'viewer', displayName: 'Vic Viewer' },
      { email: 'gone@acme.test', role: 'operator', isActive: false },
    ]));
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const login = (app: ReturnType<IntegrationContext['app']>, email: string, password = PASSWORD) =>
    request(app).post('/api/v1/auth/login').send({ email, password });

  describe('POST /auth/login', () => {
    it('returns a session + access token and sets a hardened refresh cookie', async () => {
      const res = await login(ctx.app(), 'Admin@ACME.test'); // case-insensitive email
      expect(res.status).toBe(200);
      const body = AuthResponseSchema.parse(res.body);
      expect(body.user.email).toBe('admin@acme.test');
      expect(body.organization.code).toBe('ACME');
      expect(body.role).toBe('admin');
      expect(body.permissions).toContain('users:manage');
      expect(body.expiresIn).toBe(900);
      expect(res.headers['cache-control']).toBe('no-store');

      const setCookie = (res.headers['set-cookie'] as unknown as string[]).join(';');
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Strict/i);
      expect(setCookie).toMatch(/Path=\/api\/v1\/auth/);

      // Only a hash is stored, never the token itself.
      const [row] = await ctx.db.select().from(refreshTokens);
      expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(refreshCookie(res)).not.toContain(row?.tokenHash ?? '');

      const audits = await ctx.db.select().from(auditLog);
      expect(audits.map((a) => a.action)).toContain('auth.login.succeeded');
    });

    it('gives the same 401 for a wrong password and an unknown email', async () => {
      const wrong = await login(ctx.app(), 'admin@acme.test', 'nope-nope-nope');
      const unknown = await login(ctx.app(), 'nobody@acme.test');
      for (const res of [wrong, unknown]) {
        expect(res.status).toBe(401);
        expect(res.body.code).toBe('INVALID_CREDENTIALS');
        expect(res.body.detail).toBe('Invalid email or password.');
      }
      const failed = await ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'auth.login.failed'));
      expect(failed).toHaveLength(2);
    });

    it('rejects a deactivated user with the same generic 401', async () => {
      const res = await login(ctx.app(), 'gone@acme.test');
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('INVALID_CREDENTIALS');
    });

    it('validates the body with the shared schema (400 + field errors)', async () => {
      const res = await request(ctx.app())
        .post('/api/v1/auth/login')
        .send({ email: 'not-an-email', password: '' });
      expect(res.status).toBe(400);
      const paths = (res.body.errors as Array<{ path: string }>).map((e) => e.path);
      expect(paths).toEqual(expect.arrayContaining(['body.email', 'body.password']));
    });

    it('asks for an organization when the user belongs to several', async () => {
      await createOrgWithUsers(ctx.db, 'GLOBEX', [{ email: 'admin@acme.test', role: 'viewer' }]);
      const ambiguous = await login(ctx.app(), 'admin@acme.test');
      expect(ambiguous.status).toBe(422);
      expect(ambiguous.body.code).toBe('ORGANIZATION_REQUIRED');
      expect(ambiguous.body.detail).toContain('ACME, GLOBEX');

      const chosen = await request(ctx.app())
        .post('/api/v1/auth/login')
        .send({ email: 'admin@acme.test', password: PASSWORD, organizationCode: 'GLOBEX' });
      expect(chosen.status).toBe(200);
      expect(chosen.body.role).toBe('viewer'); // role is per organization
    });

    it('rate-limits repeated failures per IP + email', async () => {
      const app = ctx.app({ config: { LOGIN_RATE_LIMIT_PER_15_MIN: '2' } });
      await login(app, 'admin@acme.test', 'wrong-1');
      await login(app, 'admin@acme.test', 'wrong-2');
      const third = await login(app, 'admin@acme.test', PASSWORD);
      expect(third.status).toBe(429);
      expect(third.body.code).toBe('RATE_LIMITED');
      // A different account from the same IP is unaffected.
      expect((await login(app, 'viewer@acme.test')).status).toBe(200);
    });

    it('rate-limits password spraying: failures per IP across all emails (Phase 10)', async () => {
      const app = ctx.app({ config: { LOGIN_IP_RATE_LIMIT_PER_15_MIN: '3' } });
      // A few guesses, each against a DIFFERENT account: the per-account limit never trips…
      expect((await login(app, 'admin@acme.test', 'Summer2026!')).status).toBe(401);
      expect((await login(app, 'gone@acme.test', 'Summer2026!')).status).toBe(401);
      expect((await login(app, 'nobody@acme.test', 'Summer2026!')).status).toBe(401);
      // …but the network has used its 3 failures: even a correct password waits.
      const fourth = await login(app, 'viewer@acme.test', PASSWORD);
      expect(fourth.status).toBe(429);
      expect(fourth.body.detail).toContain('this network');
    });

    it('rate-limits each signed-in user separately (Phase 10)', async () => {
      const app = ctx.app({ config: { USER_RATE_LIMIT_PER_MINUTE: '2' } });
      const admin = `Bearer ${(await login(app, 'admin@acme.test')).body.accessToken as string}`;
      const viewer = `Bearer ${(await login(app, 'viewer@acme.test')).body.accessToken as string}`;
      const me = (token: string) => request(app).get('/api/v1/auth/me').set('Authorization', token);

      expect((await me(admin)).status).toBe(200);
      expect((await me(admin)).status).toBe(200);
      const third = await me(admin);
      expect(third.status).toBe(429);
      expect(third.body.code).toBe('RATE_LIMITED');
      expect(third.headers['retry-after']).toBeDefined();
      // Same IP, other user: own budget.
      expect((await me(viewer)).status).toBe(200);
      // A request without a token is a 401, not counted against anyone.
      expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
    });
  });

  describe('POST /auth/refresh (rotation + reuse detection)', () => {
    it('rotates: a new cookie each time, and the old one is marked rotated', async () => {
      const app = ctx.app();
      const first = refreshCookie(await login(app, 'admin@acme.test'));

      const res = await request(app).post('/api/v1/auth/refresh').set('Cookie', first);
      expect(res.status).toBe(200);
      expect(AuthResponseSchema.parse(res.body).user.email).toBe('admin@acme.test');
      const second = refreshCookie(res);
      expect(second).not.toBe(first);

      const rows = await ctx.db.select().from(refreshTokens);
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.familyId)).size).toBe(1); // same session
      expect(rows.filter((r) => r.revokedReason === 'rotated')).toHaveLength(1);
    });

    it('detects reuse of a rotated token and revokes the whole session', async () => {
      const app = ctx.app();
      const stolen = refreshCookie(await login(app, 'admin@acme.test'));
      const legit = refreshCookie(
        await request(app).post('/api/v1/auth/refresh').set('Cookie', stolen),
      );

      // Attacker replays the old token → 401, and the family is revoked...
      const replay = await request(app).post('/api/v1/auth/refresh').set('Cookie', stolen);
      expect(replay.status).toBe(401);
      expect(replay.body.code).toBe('SESSION_EXPIRED');

      // ...so the legitimate user's newer token is dead too (both must sign in again).
      const after = await request(app).post('/api/v1/auth/refresh').set('Cookie', legit);
      expect(after.status).toBe(401);

      const reasons = (await ctx.db.select().from(refreshTokens)).map((r) => r.revokedReason);
      expect(reasons).toContain('reuse_detected');
      const audits = await ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'auth.refresh.reuse_detected'));
      expect(audits).toHaveLength(1); // committed even though the request failed
    });

    it('rejects an expired refresh token', async () => {
      let clock = new Date('2026-01-01T00:00:00Z');
      const app = ctx.app({ now: () => clock });
      const cookie = refreshCookie(await login(app, 'admin@acme.test'));
      clock = new Date('2026-01-09T00:00:00Z'); // 8 days later; TTL is 7
      const res = await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('SESSION_EXPIRED');
    });

    it('ends the session when the user is deactivated', async () => {
      const app = ctx.app();
      const cookie = refreshCookie(await login(app, 'admin@acme.test'));
      await ctx.db.update(users).set({ isActive: false }).where(eq(users.email, 'admin@acme.test'));
      const res = await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie);
      expect(res.status).toBe(401);
    });

    it('returns 401 without a cookie', async () => {
      const res = await request(ctx.app()).post('/api/v1/auth/refresh');
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('SESSION_EXPIRED');
    });
  });

  describe('POST /auth/logout', () => {
    it('revokes the session and clears the cookie; idempotent', async () => {
      const app = ctx.app();
      const cookie = refreshCookie(await login(app, 'admin@acme.test'));

      const out = await request(app).post('/api/v1/auth/logout').set('Cookie', cookie);
      expect(out.status).toBe(204);
      expect((out.headers['set-cookie'] as unknown as string[]).join(';')).toMatch(
        /wms_rt=;.*Expires=Thu, 01 Jan 1970/,
      );

      expect((await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie)).status).toBe(
        401,
      );
      expect((await request(app).post('/api/v1/auth/logout').set('Cookie', cookie)).status).toBe(
        204,
      );
      expect((await request(app).post('/api/v1/auth/logout')).status).toBe(204);
    });
  });

  describe('protected routes: authentication, RBAC and tenancy', () => {
    it('GET /auth/me returns the session for a valid token', async () => {
      const app = ctx.app();
      const { accessToken } = AuthResponseSchema.parse((await login(app, 'viewer@acme.test')).body);
      const res = await request(app).get('/api/v1/auth/me').auth(accessToken, { type: 'bearer' });
      expect(res.status).toBe(200);
      expect(res.body.role).toBe('viewer');
    });

    it('allows users:read (admin) and forbids it (viewer)', async () => {
      const app = ctx.app();
      const admin = AuthResponseSchema.parse((await login(app, 'admin@acme.test')).body);
      const viewer = AuthResponseSchema.parse((await login(app, 'viewer@acme.test')).body);

      const ok = await request(app)
        .get('/api/v1/org/members')
        .auth(admin.accessToken, { type: 'bearer' });
      expect(ok.status).toBe(200);
      const members = MemberListResponseSchema.parse(ok.body).data;
      expect(members.map((m) => m.email).sort()).toEqual([
        'admin@acme.test',
        'gone@acme.test',
        'viewer@acme.test',
      ]);

      const denied = await request(app)
        .get('/api/v1/org/members')
        .auth(viewer.accessToken, { type: 'bearer' });
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('FORBIDDEN');
    });

    it("never shows another organization's data", async () => {
      await createOrgWithUsers(ctx.db, 'GLOBEX', [{ email: 'boss@globex.test', role: 'admin' }]);
      const app = ctx.app();
      const globex = AuthResponseSchema.parse((await login(app, 'boss@globex.test')).body);
      const res = await request(app)
        .get('/api/v1/org/members')
        .auth(globex.accessToken, { type: 'bearer' });
      expect(res.body.data.map((m: { email: string }) => m.email)).toEqual(['boss@globex.test']);
      expect(globex.organization.id).not.toBe(orgId);
    });
  });

  describe('audit log is append-only (database trigger)', () => {
    it('rejects UPDATE and DELETE', async () => {
      await login(ctx.app(), 'admin@acme.test');
      // Drizzle wraps the driver error; the trigger's message is on `cause`.
      const pgMessage = (p: Promise<unknown>) =>
        p.then(
          () => 'no error',
          (err: Error) => String((err.cause as Error | undefined)?.message ?? err.message),
        );
      expect(await pgMessage(ctx.db.execute(sql`UPDATE audit_log SET action = 'x'`))).toMatch(
        /append-only: UPDATE/,
      );
      expect(await pgMessage(ctx.db.execute(sql`DELETE FROM audit_log`))).toMatch(
        /append-only: DELETE/,
      );
    });
  });
});
