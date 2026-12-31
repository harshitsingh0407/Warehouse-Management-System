import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq, sql } from 'drizzle-orm';
import {
  AuthResponseSchema,
  MemberCreatedResponseSchema,
  MemberListResponseSchema,
  MemberResponseSchema,
  PasswordResetResponseSchema,
} from '@wms/shared';
import { auditLog, memberships, organizations, users } from '../../db/schema/index.js';
import {
  createIntegrationContext,
  createOrgWithUsers,
  TEST_DB_URL,
  truncateAll,
  type IntegrationContext,
} from '../../test/integration.js';
import { REFRESH_COOKIE } from '../auth/auth.controller.js';
import { TEMPORARY_PASSWORD_PATTERN } from '../auth/temp-password.js';
import { createOrganizationWithAdmin, resetAdminPassword } from './org.bootstrap.js';

/**
 * Organization onboarding and member management (ADR-0032), end to end against wms_test:
 * HTTP → guards → validation → service → PostgreSQL → back.
 */
const PASSWORD = 'correct horse battery staple';
const NEW_PASSWORD = 'four tired forklifts at dawn';

type App = ReturnType<IntegrationContext['app']>;

function refreshCookie(res: request.Response): string {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const cookie = raw?.find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
  if (!cookie) throw new Error('no refresh cookie in response');
  return cookie.split(';')[0] ?? '';
}

describe.skipIf(!TEST_DB_URL)('org members (integration)', () => {
  let ctx: IntegrationContext;
  let orgId: string;
  let ids: Record<string, string>;

  beforeEach(async () => {
    ctx ??= createIntegrationContext();
    await truncateAll(ctx.db);
    ({ orgId, userIds: ids } = await createOrgWithUsers(ctx.db, 'ACME', [
      { email: 'admin@acme.test', role: 'admin', displayName: 'Ada Admin' },
      { email: 'manager@acme.test', role: 'manager', displayName: 'Max Manager' },
      { email: 'operator@acme.test', role: 'operator', displayName: 'Ola Operator' },
      { email: 'viewer@acme.test', role: 'viewer', displayName: 'Vic Viewer' },
    ]));
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const login = (app: App, email: string, password = PASSWORD, organizationCode?: string) =>
    request(app)
      .post('/api/v1/auth/login')
      .send({ email, password, ...(organizationCode ? { organizationCode } : {}) });

  async function token(app: App, email: string, password = PASSWORD): Promise<string> {
    const res = await login(app, email, password);
    if (res.status !== 200) throw new Error(`login ${email}: ${res.status} ${res.body.code}`);
    return AuthResponseSchema.parse(res.body).accessToken;
  }

  async function addMember(app: App, adminToken: string, body: Record<string, string>) {
    return request(app).post('/api/v1/org/members').auth(adminToken, { type: 'bearer' }).send(body);
  }

  describe('POST /org/members (add member)', () => {
    it('creates a user + membership with a hashed temporary password, shown once', async () => {
      const app = ctx.app();
      const admin = await token(app, 'admin@acme.test');
      const res = await addMember(app, admin, {
        email: 'Ravi@Acme.Test',
        displayName: 'Ravi Kumar',
        role: 'operator',
      });

      expect(res.status).toBe(201);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = MemberCreatedResponseSchema.parse(res.body);
      expect(body.temporaryPassword).toMatch(TEMPORARY_PASSWORD_PATTERN);
      expect(body.member).toMatchObject({
        email: 'ravi@acme.test',
        role: 'operator',
        isActive: true,
        mustChangePassword: true,
        sharedAccount: false,
      });

      const [row] = await ctx.db.select().from(users).where(eq(users.id, body.member.userId));
      expect(row?.passwordHash).toMatch(/^\$argon2id\$/);
      expect(row?.passwordHash).not.toContain(body.temporaryPassword);
      expect(row?.mustChangePassword).toBe(true);

      const [audit] = await ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'org.member.created'));
      expect(audit).toMatchObject({ orgId, actorUserId: ids['admin@acme.test'] });
      expect(JSON.stringify(audit?.details)).not.toContain(body.temporaryPassword);
    });

    it('refuses an email that is already registered, in any organization, any case', async () => {
      await createOrgWithUsers(ctx.db, 'GLOBEX', [{ email: 'boss@globex.test', role: 'admin' }]);
      const app = ctx.app();
      const admin = await token(app, 'admin@acme.test');
      for (const email of ['VIEWER@acme.test', 'boss@globex.test']) {
        const res = await addMember(app, admin, { email, displayName: 'Dup', role: 'viewer' });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('EMAIL_TAKEN');
        expect(res.body.errors).toEqual([
          {
            path: 'body.email',
            message: 'This email is already registered. Use a different email.',
          },
        ]);
      }
      // Globex's admin was not pulled into Acme.
      const acme = await ctx.db.select().from(memberships).where(eq(memberships.orgId, orgId));
      expect(acme).toHaveLength(4);
    });

    it('validates input with the shared schema (400 with field errors)', async () => {
      const app = ctx.app();
      const admin = await token(app, 'admin@acme.test');
      const res = await addMember(app, admin, { email: 'nope', displayName: '', role: 'owner' });
      expect(res.status).toBe(400);
      expect(res.body.errors.map((e: { path: string }) => e.path).sort()).toEqual([
        'body.displayName',
        'body.email',
        'body.role',
      ]);
    });

    it('is admin only: manager, operator and viewer get 403 (RBAC middleware)', async () => {
      const app = ctx.app();
      for (const email of ['manager@acme.test', 'operator@acme.test', 'viewer@acme.test']) {
        const t = await token(app, email);
        const res = await addMember(app, t, {
          email: `new-${email}`,
          displayName: 'X',
          role: 'admin',
        });
        expect(res.status).toBe(403);
      }
      const manager = await token(app, 'manager@acme.test');
      const list = await request(app).get('/api/v1/org/members').auth(manager, { type: 'bearer' });
      expect(list.status).toBe(200); // managers keep read-only access (users:read)
    });
  });

  describe('first sign-in with a temporary password', () => {
    async function newMember(app: App) {
      const admin = await token(app, 'admin@acme.test');
      const res = await addMember(app, admin, {
        email: 'ravi@acme.test',
        displayName: 'Ravi Kumar',
        role: 'operator',
      });
      return MemberCreatedResponseSchema.parse(res.body).temporaryPassword;
    }

    it('signs in, but everything except me / change-password answers 403', async () => {
      const app = ctx.app();
      const temp = await newMember(app);
      const res = await login(app, 'ravi@acme.test', temp);
      expect(res.status).toBe(200);
      const session = AuthResponseSchema.parse(res.body);
      expect(session.mustChangePassword).toBe(true);

      const blocked = await request(app)
        .get('/api/v1/inventory/balances')
        .auth(session.accessToken, { type: 'bearer' });
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

      const me = await request(app)
        .get('/api/v1/auth/me')
        .auth(session.accessToken, { type: 'bearer' });
      expect(me.status).toBe(200);
      expect(me.body.mustChangePassword).toBe(true);
    });

    it('change-password checks the current password and the policy', async () => {
      const app = ctx.app();
      const temp = await newMember(app);
      const session = AuthResponseSchema.parse((await login(app, 'ravi@acme.test', temp)).body);
      const change = (body: object) =>
        request(app)
          .post('/api/v1/auth/change-password')
          .auth(session.accessToken, { type: 'bearer' })
          .send(body);

      const wrong = await change({ currentPassword: 'not-it-at-all', newPassword: NEW_PASSWORD });
      expect(wrong.status).toBe(400);
      expect(wrong.body.code).toBe('WRONG_PASSWORD');
      expect(wrong.body.errors[0].path).toBe('body.currentPassword');

      const short = await change({ currentPassword: temp, newPassword: 'short' });
      expect(short.status).toBe(400);
      expect(short.body.errors[0].path).toBe('body.newPassword');

      const withEmail = await change({
        currentPassword: temp,
        newPassword: 'ravi-loves-forklifts',
      });
      expect(withEmail.status).toBe(400);
      expect(withEmail.body.code).toBe('WEAK_PASSWORD');

      const same = await change({ currentPassword: temp, newPassword: temp });
      expect(same.status).toBe(400);
      expect(same.body.code).toBe('WEAK_PASSWORD');
    });

    it('a successful change clears the flag, ends old sessions and keeps this tab signed in', async () => {
      const app = ctx.app();
      const temp = await newMember(app);
      const first = await login(app, 'ravi@acme.test', temp);
      const oldCookie = refreshCookie(first);
      const session = AuthResponseSchema.parse(first.body);

      const res = await request(app)
        .post('/api/v1/auth/change-password')
        .auth(session.accessToken, { type: 'bearer' })
        .send({ currentPassword: temp, newPassword: NEW_PASSWORD });
      expect(res.status).toBe(200);
      const fresh = AuthResponseSchema.parse(res.body);
      expect(fresh.mustChangePassword).toBe(false);
      expect(fresh.passwordChangedAt).not.toBeNull();

      // The new token opens normal routes.
      const ok = await request(app)
        .get('/api/v1/inventory/balances')
        .auth(fresh.accessToken, { type: 'bearer' });
      expect(ok.status).toBe(200);

      // The old session's refresh cookie is dead; the new one works.
      const oldRefresh = await request(app).post('/api/v1/auth/refresh').set('Cookie', oldCookie);
      expect(oldRefresh.status).toBe(401);
      const newRefresh = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', refreshCookie(res));
      expect(newRefresh.status).toBe(200);

      // Old password no longer works, the new one does.
      expect((await login(app, 'ravi@acme.test', temp)).status).toBe(401);
      expect((await login(app, 'ravi@acme.test', NEW_PASSWORD)).status).toBe(200);

      const actions = (await ctx.db.select().from(auditLog)).map((a) => a.action);
      expect(actions).toContain('auth.password.changed');
    });
  });

  describe('change role / deactivate / reset — guardrails', () => {
    it('admins cannot change their own role or deactivate themselves', async () => {
      const app = ctx.app();
      const admin = await token(app, 'admin@acme.test');
      const me = ids['admin@acme.test'];
      const demote = await request(app)
        .patch(`/api/v1/org/members/${me}`)
        .auth(admin, { type: 'bearer' })
        .send({ role: 'viewer' });
      expect(demote.status).toBe(422);
      expect(demote.body.code).toBe('CANNOT_CHANGE_SELF');

      const off = await request(app)
        .post(`/api/v1/org/members/${me}/deactivate`)
        .auth(admin, { type: 'bearer' });
      expect(off.status).toBe(422);
      expect(off.body.code).toBe('CANNOT_CHANGE_SELF');
    });

    it('never leaves an organization without an active admin, even under a race', async () => {
      const app = ctx.app();
      const adminA = await token(app, 'admin@acme.test');
      // Promote the manager to a second admin.
      const promote = await request(app)
        .patch(`/api/v1/org/members/${ids['manager@acme.test']}`)
        .auth(adminA, { type: 'bearer' })
        .send({ role: 'admin' });
      expect(MemberResponseSchema.parse(promote.body).member.role).toBe('admin');
      const adminB = await token(app, 'manager@acme.test');

      // Both admins demote each other at the same moment: the row locks serialise them, and
      // the second one finds it is no longer an admin.
      const [ab, ba] = await Promise.all([
        request(app)
          .patch(`/api/v1/org/members/${ids['manager@acme.test']}`)
          .auth(adminA, { type: 'bearer' })
          .send({ role: 'viewer' }),
        request(app)
          .patch(`/api/v1/org/members/${ids['admin@acme.test']}`)
          .auth(adminB, { type: 'bearer' })
          .send({ role: 'viewer' }),
      ]);
      expect([ab.status, ba.status].sort()).toEqual([200, 403]);

      const admins = await ctx.db
        .select()
        .from(memberships)
        .where(and(eq(memberships.orgId, orgId), eq(memberships.role, 'admin')));
      expect(admins).toHaveLength(1);
    });

    it("can't touch another organization's people (404, not 403)", async () => {
      const { userIds } = await createOrgWithUsers(ctx.db, 'GLOBEX', [
        { email: 'boss@globex.test', role: 'admin' },
        { email: 'worker@globex.test', role: 'operator' },
      ]);
      const app = ctx.app();
      const admin = await token(app, 'admin@acme.test');
      const target = userIds['worker@globex.test'];
      const attempts = [
        request(app).patch(`/api/v1/org/members/${target}`).send({ role: 'viewer' }),
        request(app).post(`/api/v1/org/members/${target}/deactivate`),
        request(app).post(`/api/v1/org/members/${target}/reset-password`),
      ];
      for (const attempt of attempts) {
        const res = await attempt.auth(admin, { type: 'bearer' });
        expect(res.status).toBe(404);
      }
      const [worker] = await ctx.db
        .select()
        .from(memberships)
        .where(eq(memberships.userId, target!));
      expect(worker).toMatchObject({ role: 'operator', isActive: true });
    });

    it('deactivation ends access to this organization at once; reactivation restores it', async () => {
      const app = ctx.app();
      const admin = await token(app, 'admin@acme.test');
      const opLogin = await login(app, 'operator@acme.test');
      const opCookie = refreshCookie(opLogin);

      const off = await request(app)
        .post(`/api/v1/org/members/${ids['operator@acme.test']}/deactivate`)
        .auth(admin, { type: 'bearer' });
      expect(MemberResponseSchema.parse(off.body).member.isActive).toBe(false);

      expect((await request(app).post('/api/v1/auth/refresh').set('Cookie', opCookie)).status).toBe(
        401,
      );
      const denied = await login(app, 'operator@acme.test');
      expect(denied.status).toBe(403);

      await request(app)
        .post(`/api/v1/org/members/${ids['operator@acme.test']}/reactivate`)
        .auth(admin, { type: 'bearer' });
      expect((await login(app, 'operator@acme.test')).status).toBe(200);
    });

    it('reset password: new temporary password, old one and old sessions stop working', async () => {
      const app = ctx.app();
      const admin = await token(app, 'admin@acme.test');
      const vicCookie = refreshCookie(await login(app, 'viewer@acme.test'));

      const res = await request(app)
        .post(`/api/v1/org/members/${ids['viewer@acme.test']}/reset-password`)
        .auth(admin, { type: 'bearer' });
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const { temporaryPassword, member } = PasswordResetResponseSchema.parse(res.body);
      expect(member.mustChangePassword).toBe(true);

      expect(
        (await request(app).post('/api/v1/auth/refresh').set('Cookie', vicCookie)).status,
      ).toBe(401);
      expect((await login(app, 'viewer@acme.test')).status).toBe(401);
      const fresh = AuthResponseSchema.parse(
        (await login(app, 'viewer@acme.test', temporaryPassword)).body,
      );
      expect(fresh.mustChangePassword).toBe(true);
    });

    it('refuses to reset the password of someone who also works for another organization', async () => {
      await createOrgWithUsers(ctx.db, 'GLOBEX', [
        { email: 'boss@globex.test', role: 'admin' },
        { email: 'operator@acme.test', role: 'viewer' }, // same person, second organization
      ]);
      const app = ctx.app();
      const admin = await token(app, 'admin@acme.test');
      const list = MemberListResponseSchema.parse(
        (await request(app).get('/api/v1/org/members').auth(admin, { type: 'bearer' })).body,
      );
      expect(list.data.find((m) => m.email === 'operator@acme.test')?.sharedAccount).toBe(true);

      const res = await request(app)
        .post(`/api/v1/org/members/${ids['operator@acme.test']}/reset-password`)
        .auth(admin, { type: 'bearer' });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('SHARED_ACCOUNT');
    });
  });

  describe('platform CLI: org:create and org:reset-admin', () => {
    it('creates an empty organization with its first admin, leaving other data untouched', async () => {
      const before = await ctx.db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM memberships WHERE org_id = ${orgId}`,
      );
      const created = await createOrganizationWithAdmin(ctx.db, {
        code: 'BLINKIT',
        name: 'Blinkit Raebareli',
        adminEmail: 'admin@blinkit.test',
        adminName: 'Ravi Admin',
      });
      expect(created.temporaryPassword).toMatch(TEMPORARY_PASSWORD_PATTERN);

      const after = await ctx.db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM memberships WHERE org_id = ${orgId}`,
      );
      expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
      const blinkitMembers = await ctx.db
        .select()
        .from(memberships)
        .where(eq(memberships.orgId, created.organization.id));
      expect(blinkitMembers).toEqual([
        expect.objectContaining({ role: 'admin', isActive: true, userId: created.admin.id }),
      ]);

      // The first admin signs in with the temporary password and must change it.
      const res = await login(ctx.app(), 'admin@blinkit.test', created.temporaryPassword);
      expect(AuthResponseSchema.parse(res.body)).toMatchObject({
        mustChangePassword: true,
        role: 'admin',
        organization: { code: 'BLINKIT' },
      });
    });

    it('is all-or-nothing: a taken email or code creates nothing', async () => {
      await expect(
        createOrganizationWithAdmin(ctx.db, {
          code: 'ZEPTO',
          name: 'Zepto',
          adminEmail: 'admin@acme.test',
          adminName: 'Dup',
        }),
      ).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });
      await expect(
        createOrganizationWithAdmin(ctx.db, {
          code: 'ACME',
          name: 'Acme again',
          adminEmail: 'new@acme2.test',
          adminName: 'New',
        }),
      ).rejects.toMatchObject({ code: 'DUPLICATE_CODE' });
      const orgs = await ctx.db.select({ code: organizations.code }).from(organizations);
      expect(orgs.map((o) => o.code)).toEqual(['ACME']);
      const strays = await ctx.db.select().from(users).where(eq(users.email, 'new@acme2.test'));
      expect(strays).toHaveLength(0);
    });

    it('break-glass reset works only for an active admin of that organization', async () => {
      await expect(
        resetAdminPassword(ctx.db, { code: 'ACME', email: 'operator@acme.test' }),
      ).rejects.toMatchObject({ status: 422 });

      const result = await resetAdminPassword(ctx.db, { code: 'ACME', email: 'admin@acme.test' });
      expect(result.temporaryPassword).toMatch(TEMPORARY_PASSWORD_PATTERN);
      const res = await login(ctx.app(), 'admin@acme.test', result.temporaryPassword);
      expect(AuthResponseSchema.parse(res.body).mustChangePassword).toBe(true);
      const actions = (await ctx.db.select().from(auditLog)).map((a) => a.action);
      expect(actions).toContain('org.admin.password_reset');
    });
  });
});
