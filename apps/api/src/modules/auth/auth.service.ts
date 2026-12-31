import {
  ErrorCode,
  passwordProblem,
  permissionsForRole,
  type AuthResponse,
  type ChangePasswordRequest,
  type LoginRequest,
  type Session,
} from '@wms/shared';
import type { Config } from '../../config/env.js';
import { withTx, type Db, type DbExecutor } from '../../db/client.js';
import {
  AppError,
  BusinessRuleError,
  ForbiddenError,
  UnauthenticatedError,
} from '../../lib/errors.js';
import { createConcurrencyGate } from '../../lib/concurrency-gate.js';
import { newId } from '../../lib/ids.js';
import type { RequestContext } from '../../lib/request-context.js';
import { recordAudit } from '../audit/audit.repository.js';
import * as repo from './auth.repository.js';
import { burnPasswordCheck, hashPassword, verifyPassword } from './password.js';
import {
  generateRefreshToken,
  hashRefreshToken,
  type AccessClaims,
  type TokenService,
} from './tokens.js';

/** What the controller needs: the JSON body plus the cookie value to set. */
export interface IssuedSession {
  body: AuthResponse;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export interface AuthServiceDeps {
  db: Db;
  tokens: TokenService;
  config: Pick<
    Config,
    'REFRESH_TOKEN_TTL_DAYS' | 'PASSWORD_CHECK_CONCURRENCY' | 'PASSWORD_CHECK_QUEUE'
  >;
  now?: () => Date;
}

const DAY_MS = 86_400_000;

/** One generic message for every login failure: never reveal whether the email exists. */
const invalidCredentials = () =>
  new UnauthenticatedError(ErrorCode.INVALID_CREDENTIALS, {
    detail: 'Invalid email or password.',
  });

const sessionExpired = (reason: string) =>
  new UnauthenticatedError(ErrorCode.SESSION_EXPIRED, {
    detail: 'Your session has ended. Please sign in again.',
    context: { reason }, // logs only
  });

/**
 * Auth business logic. No Express here: input is plain data + RequestContext, output is plain
 * data or a typed AppError. Data flow for login:
 *
 *   controller → login(input, ctx)
 *     → repo.findUserByEmail           (SELECT users)
 *     → verifyPassword                 (argon2id, ~30 ms, off the main thread)
 *     → choose organization            (memberships ⋈ organizations)
 *     → TX: insert refresh token + update last_login_at + audit row  (all or nothing)
 *     → sign access JWT
 *   ← { body, refreshToken } → controller sets cookie + JSON
 */
export function createAuthService({ db, tokens, config, now = () => new Date() }: AuthServiceDeps) {
  const refreshTtlMs = config.REFRESH_TOKEN_TTL_DAYS * DAY_MS;
  // Every argon2 check in login goes through this gate (Phase 10): a login flood gets fast 503s
  // instead of exhausting CPU, memory and the libuv thread pool.
  const passwordGate = createConcurrencyGate({
    concurrency: config.PASSWORD_CHECK_CONCURRENCY,
    queue: config.PASSWORD_CHECK_QUEUE,
    busyDetail: 'Sign-in is busy right now. Nothing was changed; try again in a few seconds.',
  });

  function toSession(user: repo.UserRow, membership: repo.MembershipWithOrg): Session {
    return {
      user: { id: user.id, email: user.email, displayName: user.displayName },
      organization: {
        id: membership.org.id,
        code: membership.org.code,
        name: membership.org.name,
      },
      role: membership.role,
      permissions: [...permissionsForRole(membership.role)],
      mustChangePassword: user.mustChangePassword,
      passwordChangedAt: user.passwordChangedAt?.toISOString() ?? null,
    };
  }

  /** User, membership and organization all still active: the three checks for every session. */
  function canUse(
    user: repo.UserRow | undefined,
    membership: repo.MembershipWithOrg | undefined,
  ): membership is repo.MembershipWithOrg {
    return Boolean(user?.isActive && membership?.isActive && membership.org.isActive);
  }

  async function issue(
    exec: DbExecutor,
    session: Session,
    familyId: string,
    ctx: RequestContext,
  ): Promise<{ row: repo.RefreshTokenRow; refreshToken: string; body: AuthResponse }> {
    const refreshToken = generateRefreshToken();
    const row = await repo.insertRefreshToken(exec, {
      userId: session.user.id,
      orgId: session.organization.id,
      familyId,
      tokenHash: hashRefreshToken(refreshToken),
      expiresAt: new Date(now().getTime() + refreshTtlMs),
      createdByIp: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
    });
    const access = await tokens.signAccessToken({
      userId: session.user.id,
      orgId: session.organization.id,
      role: session.role,
      sessionId: familyId,
      mustChangePassword: session.mustChangePassword,
    });
    return {
      row,
      refreshToken,
      body: { ...session, accessToken: access.token, expiresIn: access.expiresIn },
    };
  }

  async function login(input: LoginRequest, ctx: RequestContext): Promise<IssuedSession> {
    const user = await repo.findUserByEmail(db, input.email);
    if (!user) {
      await passwordGate.run(() => burnPasswordCheck(input.password)); // equal timing
      await recordAudit(db, ctx, {
        action: 'auth.login.failed',
        details: { email: input.email, reason: 'unknown_email' },
      });
      throw invalidCredentials();
    }

    const passwordOk = await passwordGate.run(() =>
      verifyPassword(user.passwordHash, input.password),
    );
    if (!passwordOk || !user.isActive) {
      await recordAudit(db, ctx, {
        action: 'auth.login.failed',
        actorUserId: user.id,
        details: { reason: passwordOk ? 'user_inactive' : 'wrong_password' },
      });
      throw invalidCredentials();
    }

    // Password is correct: from here on, specific messages are safe to show.
    const memberships = await repo.findMembershipsForUser(db, user.id);
    let membership: repo.MembershipWithOrg | undefined;
    if (input.organizationCode) {
      membership = memberships.find((m) => m.org.code === input.organizationCode);
      if (!membership) {
        throw new ForbiddenError({
          detail: `You don't have access to organization ${input.organizationCode}.`,
        });
      }
    } else if (memberships.length === 1) {
      membership = memberships[0];
    } else if (memberships.length > 1) {
      throw new BusinessRuleError(ErrorCode.ORGANIZATION_REQUIRED, {
        detail: `Choose an organization: ${memberships.map((m) => m.org.code).join(', ')}.`,
      });
    }
    if (!membership) {
      throw new ForbiddenError({ detail: 'Your account has no access to any organization.' });
    }

    const session = toSession(user, membership);
    const familyId = newId(); // a new login = a new token family = a new session
    const issued = await withTx(db, async (tx) => {
      const result = await issue(tx, session, familyId, ctx);
      await repo.touchLastLogin(tx, user.id, now());
      await recordAudit(tx, ctx, {
        action: 'auth.login.succeeded',
        orgId: membership.org.id,
        actorUserId: user.id,
        details: { sessionId: familyId },
      });
      return result;
    });

    ctx.log.info(
      { userId: user.id, orgId: membership.org.id, sessionId: familyId },
      'login succeeded',
    );
    return {
      body: issued.body,
      refreshToken: issued.refreshToken,
      refreshExpiresAt: issued.row.expiresAt,
    };
  }

  type RefreshOutcome =
    | { kind: 'ok'; issued: IssuedSession }
    | {
        kind: 'reject';
        reason: string;
        reuse?: { familyId: string; userId: string; orgId: string };
      };

  /**
   * Exchange a refresh token for a new access token AND a new refresh token (rotation).
   *
   * The transaction never throws for business outcomes: it RETURNS them, and we throw after
   * it commits. Otherwise revoking a stolen family would be rolled back by the very error
   * that reports it.
   */
  async function refresh(
    rawToken: string | undefined,
    ctx: RequestContext,
  ): Promise<IssuedSession> {
    if (!rawToken) throw sessionExpired('no_cookie');
    const tokenHash = hashRefreshToken(rawToken);
    const at = now();

    const outcome = await withTx(db, async (tx): Promise<RefreshOutcome> => {
      const current = await repo.findRefreshTokenForUpdate(tx, tokenHash);
      if (!current) return { kind: 'reject', reason: 'unknown_token' };

      if (current.revokedAt) {
        if (current.revokedReason === 'rotated') {
          // A token that was already exchanged is being used AGAIN. The legitimate client
          // holds the newer token, so whoever sent this one copied it: assume theft and end
          // the whole session for everyone holding any token of this family.
          await repo.revokeFamily(tx, current.familyId, 'reuse_detected', at);
          await recordAudit(tx, ctx, {
            action: 'auth.refresh.reuse_detected',
            orgId: current.orgId,
            actorUserId: current.userId,
            details: { sessionId: current.familyId },
          });
          return {
            kind: 'reject',
            reason: 'reuse_detected',
            reuse: { familyId: current.familyId, userId: current.userId, orgId: current.orgId },
          };
        }
        return { kind: 'reject', reason: `revoked_${current.revokedReason ?? 'unknown'}` };
      }

      if (current.expiresAt.getTime() <= at.getTime()) {
        return { kind: 'reject', reason: 'expired' };
      }

      // Access can be withdrawn at any time: re-check the user and membership on every refresh.
      // This bounds how long a deactivated user keeps access to one access-token lifetime.
      const user = await repo.findUserById(tx, current.userId);
      const membership = user?.isActive
        ? await repo.findMembership(tx, current.userId, current.orgId)
        : undefined;
      if (!user || !canUse(user, membership)) {
        await repo.revokeFamily(tx, current.familyId, 'access_revoked', at);
        return { kind: 'reject', reason: 'access_revoked' };
      }

      const result = await issue(tx, toSession(user, membership), current.familyId, ctx);
      await repo.markRotated(tx, current.id, result.row.id, at);
      return {
        kind: 'ok',
        issued: {
          body: result.body,
          refreshToken: result.refreshToken,
          refreshExpiresAt: result.row.expiresAt,
        },
      };
    });

    if (outcome.kind === 'reject') {
      if (outcome.reuse) {
        ctx.log.warn({ ...outcome.reuse }, 'refresh token reuse detected: session revoked');
      }
      throw sessionExpired(outcome.reason);
    }
    ctx.log.debug({ userId: outcome.issued.body.user.id }, 'refresh token rotated');
    return outcome.issued;
  }

  /** End the session of this refresh token. Idempotent: logging out twice is fine. */
  async function logout(rawToken: string | undefined, ctx: RequestContext): Promise<void> {
    if (!rawToken) return;
    const token = await repo.findRefreshTokenByHash(db, hashRefreshToken(rawToken));
    if (!token) return;
    await withTx(db, async (tx) => {
      const revoked = await repo.revokeFamily(tx, token.familyId, 'logout', now());
      if (revoked > 0) {
        await recordAudit(tx, ctx, {
          action: 'auth.logout',
          orgId: token.orgId,
          actorUserId: token.userId,
          details: { sessionId: token.familyId },
        });
      }
    });
  }

  /** Current session for a verified access token (fresh from the DB, not just the JWT). */
  async function me(claims: AccessClaims): Promise<Session> {
    const user = await repo.findUserById(db, claims.userId);
    const membership = user?.isActive
      ? await repo.findMembership(db, claims.userId, claims.orgId)
      : undefined;
    // Same three checks as refresh (user active, membership active, organization active).
    if (!user || !canUse(user, membership)) throw sessionExpired('access_revoked');
    return toSession(user, membership);
  }

  /**
   * POST /auth/change-password (ADR-0032). The signed-in user sets their own password: after a
   * temporary one (first sign-in, forced) or any time from My account.
   *
   *   verify current password (argon2, through the same gate as login)
   *   → check the policy, including "not your email name" (needs the user, so done here)
   *   → TX: new hash + clear the "must change" flag + end EVERY session of this user
   *         (all organizations: anyone holding the old password's sessions is out)
   *         + start a fresh session for this tab + audit row
   *   ← a new session (new tokens, no `pwc` claim), so this tab carries on signed in
   */
  async function changePassword(
    claims: { userId: string; orgId: string },
    input: ChangePasswordRequest,
    ctx: RequestContext,
  ): Promise<IssuedSession> {
    const user = await repo.findUserById(db, claims.userId);
    const membership = user?.isActive
      ? await repo.findMembership(db, claims.userId, claims.orgId)
      : undefined;
    if (!user || !canUse(user, membership)) throw sessionExpired('access_revoked');

    const currentOk = await passwordGate.run(() =>
      verifyPassword(user.passwordHash, input.currentPassword),
    );
    if (!currentOk) {
      await recordAudit(db, ctx, {
        action: 'auth.password.change_failed',
        orgId: claims.orgId,
        actorUserId: user.id,
        details: { reason: 'wrong_current_password' },
      });
      throw new AppError(400, ErrorCode.WRONG_PASSWORD, 'Wrong password', {
        detail: 'Your current password is incorrect.',
        errors: [{ path: 'body.currentPassword', message: 'Your current password is incorrect.' }],
      });
    }

    const problem =
      input.newPassword === input.currentPassword
        ? 'Choose a password different from your current one.'
        : passwordProblem(input.newPassword, { email: user.email });
    if (problem) {
      throw new AppError(400, ErrorCode.WEAK_PASSWORD, 'Weak password', {
        detail: problem,
        errors: [{ path: 'body.newPassword', message: problem }],
      });
    }

    const passwordHash = await passwordGate.run(() => hashPassword(input.newPassword));
    const at = now();
    const familyId = newId();
    const issued = await withTx(db, async (tx) => {
      await repo.setPassword(tx, user.id, { passwordHash, temporary: false, at });
      const ended = await repo.revokeAllForUser(tx, user.id, 'password_changed', at);
      const fresh = { ...user, mustChangePassword: false, passwordChangedAt: at };
      const result = await issue(tx, toSession(fresh, membership), familyId, ctx);
      await recordAudit(tx, ctx, {
        action: 'auth.password.changed',
        orgId: claims.orgId,
        actorUserId: user.id,
        entityType: 'user',
        entityId: user.id,
        details: { wasTemporary: user.mustChangePassword, sessionsEnded: ended },
      });
      return result;
    });

    ctx.log.info({ userId: user.id, sessionId: familyId }, 'password changed');
    return {
      body: issued.body,
      refreshToken: issued.refreshToken,
      refreshExpiresAt: issued.row.expiresAt,
    };
  }

  return { login, refresh, logout, me, changePassword };
}

export type AuthService = ReturnType<typeof createAuthService>;
