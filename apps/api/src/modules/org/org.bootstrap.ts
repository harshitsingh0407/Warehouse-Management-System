import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { DisplayNameSchema, EmailSchema, ErrorCode, OrganizationCodeSchema } from '@wms/shared';
import { withTx, type Db } from '../../db/client.js';
import { memberships, organizations } from '../../db/schema/index.js';
import { BusinessRuleError, NotFoundError } from '../../lib/errors.js';
import { recordAudit } from '../audit/audit.repository.js';
import {
  findMembership,
  findUserByEmail,
  revokeAllForUser,
  setPassword,
} from '../auth/auth.repository.js';
import {
  insertOrganization,
  insertUserWithMembership,
  newTemporaryCredential,
} from './org.provisioning.js';

/**
 * Platform-admin operations, run from the command line only (ADR-0032). There is deliberately
 * no HTTP endpoint for these: creating a client organization, or rescuing a locked-out admin,
 * needs access to the server, the same as running migrations.
 *
 *   pnpm org:create       new organization + its first admin (temporary password, shown once)
 *   pnpm org:reset-admin  break-glass: new temporary password for an organization's admin
 */

/** The CLI runs without a request: audit rows get no request id or IP, and say "via: cli". */
const CLI_CONTEXT = { requestId: undefined, ip: undefined };

export const CreateOrganizationInputSchema = z.object({
  code: OrganizationCodeSchema,
  name: z.string().trim().min(2, 'Use at least 2 characters').max(200),
  adminEmail: EmailSchema,
  adminName: DisplayNameSchema,
});
export type CreateOrganizationInput = z.infer<typeof CreateOrganizationInputSchema>;

export interface CreatedOrganization {
  organization: { id: string; code: string; name: string };
  admin: { id: string; email: string; displayName: string };
  temporaryPassword: string;
}

/**
 * One transaction: organization + admin user + admin membership + audit row. If any part
 * fails (duplicate code, email already registered), nothing is created. Other organizations'
 * data is never read or touched: the new organization starts completely empty.
 */
export async function createOrganizationWithAdmin(
  db: Db,
  input: CreateOrganizationInput,
): Promise<CreatedOrganization> {
  const credential = await newTemporaryCredential(); // hash before the transaction
  return withTx(db, async (tx) => {
    const organization = await insertOrganization(tx, { code: input.code, name: input.name });
    const { userId } = await insertUserWithMembership(tx, {
      orgId: organization.id,
      email: input.adminEmail,
      displayName: input.adminName,
      role: 'admin',
      credential,
    });
    await recordAudit(tx, CLI_CONTEXT, {
      action: 'org.created',
      orgId: organization.id,
      actorUserId: null,
      entityType: 'organization',
      entityId: organization.id,
      details: {
        via: 'cli',
        code: organization.code,
        name: organization.name,
        adminUserId: userId,
        adminEmail: input.adminEmail,
      },
    });
    return {
      organization,
      admin: { id: userId, email: input.adminEmail, displayName: input.adminName },
      temporaryPassword: credential.temporaryPassword,
    };
  });
}

export const ResetAdminInputSchema = z.object({
  code: OrganizationCodeSchema,
  email: EmailSchema,
});
export type ResetAdminInput = z.infer<typeof ResetAdminInputSchema>;

export interface ResetAdminResult {
  organization: { code: string; name: string };
  admin: { id: string; email: string; displayName: string };
  temporaryPassword: string;
  sessionsEnded: number;
  /** Also a member of other organizations: their new password opens those too. */
  otherOrganizations: number;
}

/**
 * Break-glass reset: an organization's only admin forgot their password, so nobody inside the
 * organization can reset it. Narrow on purpose: it only works for an ACTIVE ADMIN of the given
 * organization, and it is recorded in that organization's audit log.
 */
export async function resetAdminPassword(
  db: Db,
  input: ResetAdminInput,
): Promise<ResetAdminResult> {
  const credential = await newTemporaryCredential();
  return withTx(db, async (tx) => {
    const [organization] = await tx
      .select({ id: organizations.id, code: organizations.code, name: organizations.name })
      .from(organizations)
      .where(eq(organizations.code, input.code))
      .limit(1);
    if (!organization) {
      throw new NotFoundError(ErrorCode.NOT_FOUND, {
        detail: `No organization with code ${input.code}.`,
      });
    }
    const user = await findUserByEmail(tx, input.email);
    const membership = user ? await findMembership(tx, user.id, organization.id) : undefined;
    if (!user || !membership || membership.role !== 'admin' || !membership.isActive) {
      throw new BusinessRuleError(ErrorCode.BUSINESS_RULE_VIOLATION, {
        detail: `${input.email} is not an active admin of ${organization.code}. This command only resets an admin's password.`,
      });
    }

    const at = new Date();
    await setPassword(tx, user.id, { passwordHash: credential.passwordHash, temporary: true, at });
    const sessionsEnded = await revokeAllForUser(tx, user.id, 'password_reset', at);
    const orgsOfUser = await tx
      .select({ orgId: memberships.orgId })
      .from(memberships)
      .where(eq(memberships.userId, user.id));
    await recordAudit(tx, CLI_CONTEXT, {
      action: 'org.admin.password_reset',
      orgId: organization.id,
      actorUserId: null,
      entityType: 'user',
      entityId: user.id,
      details: { via: 'cli', email: user.email, sessionsEnded },
    });
    return {
      organization: { code: organization.code, name: organization.name },
      admin: { id: user.id, email: user.email, displayName: user.displayName },
      temporaryPassword: credential.temporaryPassword,
      sessionsEnded,
      otherOrganizations: orgsOfUser.length - 1,
    };
  });
}
