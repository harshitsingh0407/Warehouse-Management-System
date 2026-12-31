import {
  ErrorCode,
  type CreateMemberRequest,
  type Member,
  type MemberCreatedResponse,
  type MemberListResponse,
  type MemberResponse,
  type PasswordResetResponse,
  type Role,
} from '@wms/shared';
import { withTx, type Db, type DbExecutor } from '../../db/client.js';
import { BusinessRuleError, ForbiddenError } from '../../lib/errors.js';
import { notFound, tenantOf } from '../../lib/guards.js';
import type { RequestContext } from '../../lib/request-context.js';
import { recordAudit } from '../audit/audit.repository.js';
import { revokeAllForUser, setPassword } from '../auth/auth.repository.js';
import { insertUserWithMembership, newTemporaryCredential } from './org.provisioning.js';
import * as repo from './org.repository.js';

/**
 * Organization members (ADR-0032). Every method works inside the CALLER's organization
 * (orgId from the signed token, never from the request), so an admin can only ever see and
 * change their own organization's people. Someone from another organization is "not found".
 *
 * Routes guard these with `users:manage` (admin only); the service adds what a route guard
 * can't know:
 *  - the caller is STILL an active admin right now (their token may be up to 15 minutes old),
 *  - the organization keeps at least one active admin (last-admin guard, with row locks),
 *  - admins don't deactivate, demote or reset themselves here,
 *  - a password shared with another organization is not reset by this organization's admin.
 */

function toMember(row: repo.MemberRow): Member {
  return {
    userId: row.userId,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    isActive: row.membershipActive && row.accountActive,
    mustChangePassword: row.mustChangePassword,
    sharedAccount: row.organizationCount > 1,
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

const memberNotFound = () => notFound('Member');

function cannotChangeSelf(detail: string): BusinessRuleError {
  return new BusinessRuleError(ErrorCode.CANNOT_CHANGE_SELF, { detail });
}

function lastAdmin(detail: string): BusinessRuleError {
  return new BusinessRuleError(ErrorCode.LAST_ADMIN, { detail });
}

export function createOrgService(db: Db, now: () => Date = () => new Date()) {
  async function loadMember(exec: DbExecutor, orgId: string, userId: string) {
    const row = await repo.findMember(exec, orgId, userId);
    if (!row) throw memberNotFound();
    return row;
  }

  /**
   * Lock the organization's active admins and check the caller is one of them. Must be the
   * FIRST statement of every member-changing transaction (same lock order everywhere).
   */
  async function lockAdminsAsActor(exec: DbExecutor, orgId: string, actorId: string) {
    const admins = await repo.lockActiveAdmins(exec, orgId);
    if (!admins.includes(actorId)) {
      throw new ForbiddenError({
        detail: "You don't have permission to perform this action.",
        context: { reason: 'actor_no_longer_admin' }, // logs only
      });
    }
    return admins;
  }

  async function listMembers(ctx: RequestContext): Promise<MemberListResponse> {
    const { orgId } = tenantOf(ctx);
    const rows = await repo.listMembers(db, orgId);
    return { data: rows.map(toMember) };
  }

  /**
   * POST /org/members: new user + membership with a generated temporary password, returned
   * ONCE. The admin shares it with the person, who must replace it at first sign-in.
   */
  async function createMember(
    ctx: RequestContext,
    input: CreateMemberRequest,
  ): Promise<MemberCreatedResponse> {
    const { orgId, userId: actorId } = tenantOf(ctx);
    const credential = await newTemporaryCredential(); // hash before the transaction

    const member = await withTx(db, async (tx) => {
      await lockAdminsAsActor(tx, orgId, actorId);
      const { userId } = await insertUserWithMembership(tx, { orgId, ...input, credential });
      await recordAudit(tx, ctx, {
        action: 'org.member.created',
        orgId,
        actorUserId: actorId,
        entityType: 'user',
        entityId: userId,
        details: { email: input.email, displayName: input.displayName, role: input.role },
      });
      return toMember(await loadMember(tx, orgId, userId));
    });

    ctx.log.info({ memberId: member.userId, role: member.role }, 'member created');
    return { member, temporaryPassword: credential.temporaryPassword };
  }

  /**
   * PATCH /org/members/:userId { role }. Takes effect at the member's next token refresh
   * (within one access-token lifetime), because the refresh reads the role from the database.
   */
  async function changeRole(
    ctx: RequestContext,
    targetId: string,
    role: Role,
  ): Promise<MemberResponse> {
    const { orgId, userId: actorId } = tenantOf(ctx);
    if (targetId === actorId) {
      throw cannotChangeSelf(
        "You can't change your own role. Ask another admin of your organization to do it.",
      );
    }

    const member = await withTx(db, async (tx) => {
      const admins = await lockAdminsAsActor(tx, orgId, actorId);
      const target = await loadMember(tx, orgId, targetId);
      if (target.role === role) return toMember(target); // nothing to do, no audit noise

      const losesAdmin = target.role === 'admin' && target.membershipActive && role !== 'admin';
      if (losesAdmin && admins.length <= 1) {
        throw lastAdmin('Your organization must keep at least one active admin.');
      }
      await repo.setMemberRole(tx, orgId, targetId, role);
      await recordAudit(tx, ctx, {
        action: 'org.member.role_changed',
        orgId,
        actorUserId: actorId,
        entityType: 'user',
        entityId: targetId,
        details: { from: target.role, to: role },
      });
      return toMember(await loadMember(tx, orgId, targetId));
    });
    return { member };
  }

  /**
   * POST /org/members/:userId/deactivate. Membership only (their other organizations are not
   * affected); their sessions in THIS organization end now, and sign-in here is refused.
   * History (audit log, ledger, tasks) keeps their name: rows are never deleted.
   */
  async function deactivate(ctx: RequestContext, targetId: string): Promise<MemberResponse> {
    const { orgId, userId: actorId } = tenantOf(ctx);
    if (targetId === actorId) {
      throw cannotChangeSelf("You can't deactivate yourself.");
    }

    const member = await withTx(db, async (tx) => {
      const admins = await lockAdminsAsActor(tx, orgId, actorId);
      const target = await loadMember(tx, orgId, targetId);
      if (!target.membershipActive) return toMember(target);

      if (target.role === 'admin' && admins.length <= 1) {
        throw lastAdmin('Your organization must keep at least one active admin.');
      }
      await repo.setMemberActive(tx, orgId, targetId, false);
      const ended = await revokeAllForUser(tx, targetId, 'access_revoked', now(), { orgId });
      await recordAudit(tx, ctx, {
        action: 'org.member.deactivated',
        orgId,
        actorUserId: actorId,
        entityType: 'user',
        entityId: targetId,
        details: { role: target.role, sessionsEnded: ended },
      });
      return toMember(await loadMember(tx, orgId, targetId));
    });
    return { member };
  }

  /** POST /org/members/:userId/reactivate */
  async function reactivate(ctx: RequestContext, targetId: string): Promise<MemberResponse> {
    const { orgId, userId: actorId } = tenantOf(ctx);

    const member = await withTx(db, async (tx) => {
      await lockAdminsAsActor(tx, orgId, actorId);
      const target = await loadMember(tx, orgId, targetId);
      if (target.membershipActive) return toMember(target);

      await repo.setMemberActive(tx, orgId, targetId, true);
      await recordAudit(tx, ctx, {
        action: 'org.member.reactivated',
        orgId,
        actorUserId: actorId,
        entityType: 'user',
        entityId: targetId,
        details: { role: target.role },
      });
      return toMember(await loadMember(tx, orgId, targetId));
    });
    return { member };
  }

  /**
   * POST /org/members/:userId/reset-password: a new temporary password (returned ONCE), the
   * "must change" flag set, and every session of that person ended.
   *
   * Refused for someone who also belongs to another organization: their one password opens
   * that organization too, and this admin has no authority there (they change it themselves).
   */
  async function resetPassword(
    ctx: RequestContext,
    targetId: string,
  ): Promise<PasswordResetResponse> {
    const { orgId, userId: actorId } = tenantOf(ctx);
    if (targetId === actorId) {
      throw cannotChangeSelf('To change your own password, use My account → Change password.');
    }
    const credential = await newTemporaryCredential();

    const member = await withTx(db, async (tx) => {
      await lockAdminsAsActor(tx, orgId, actorId);
      const target = await loadMember(tx, orgId, targetId);
      if (target.organizationCount > 1) {
        throw new BusinessRuleError(ErrorCode.SHARED_ACCOUNT, {
          detail: `${target.displayName} also works for another organization, so only they can change their password (My account → Change password).`,
        });
      }
      const at = now();
      await setPassword(tx, targetId, {
        passwordHash: credential.passwordHash,
        temporary: true,
        at,
      });
      const ended = await revokeAllForUser(tx, targetId, 'password_reset', at);
      await recordAudit(tx, ctx, {
        action: 'org.member.password_reset',
        orgId,
        actorUserId: actorId,
        entityType: 'user',
        entityId: targetId,
        details: { sessionsEnded: ended },
      });
      return toMember(await loadMember(tx, orgId, targetId));
    });

    ctx.log.info({ memberId: targetId }, 'member password reset');
    return { member, temporaryPassword: credential.temporaryPassword };
  }

  return { listMembers, createMember, changeRole, deactivate, reactivate, resetPassword };
}

export type OrgService = ReturnType<typeof createOrgService>;
