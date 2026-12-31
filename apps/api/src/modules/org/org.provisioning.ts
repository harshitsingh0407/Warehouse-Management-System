import { ErrorCode, type Role } from '@wms/shared';
import type { DbExecutor } from '../../db/client.js';
import { memberships, organizations, users } from '../../db/schema/index.js';
import { ConflictError } from '../../lib/errors.js';
import { findPgError } from '../../lib/pg-errors.js';
import { findUserByEmail } from '../auth/auth.repository.js';
import { hashPassword } from '../auth/password.js';
import { generateTemporaryPassword } from '../auth/temp-password.js';

/**
 * Creating organizations and people (ADR-0032). ONE place for these rules, used by:
 *  - the CLI   `pnpm org:create` (platform admin: new organization + its first admin),
 *  - the API   POST /org/members (an organization admin adds a team member).
 *
 * Both give the new person a GENERATED temporary password, shown once, and mark the account
 * "must change password", so the shared password stops working at their first sign-in.
 */

export interface TemporaryCredential {
  /** Plain text: returned ONCE to the caller to share, never stored or logged. */
  temporaryPassword: string;
  /** argon2id hash: the only form that reaches the database. */
  passwordHash: string;
}

/**
 * Generate and hash a temporary password. Hashing (~30 ms of CPU) is done BEFORE the caller
 * opens its transaction, so row locks are never held while the hasher runs.
 */
export async function newTemporaryCredential(): Promise<TemporaryCredential> {
  const temporaryPassword = generateTemporaryPassword();
  return { temporaryPassword, passwordHash: await hashPassword(temporaryPassword) };
}

export function emailTakenError(cause?: unknown): ConflictError {
  const message = 'This email is already registered. Use a different email.';
  return new ConflictError(ErrorCode.EMAIL_TAKEN, {
    detail: message,
    errors: [{ path: 'body.email', message }],
    ...(cause === undefined ? {} : { cause }),
  });
}

export function duplicateOrganizationError(code: string, cause?: unknown): ConflictError {
  const message = `An organization with code ${code} already exists.`;
  return new ConflictError(ErrorCode.DUPLICATE_CODE, {
    detail: message,
    errors: [{ path: 'code', message }],
    ...(cause === undefined ? {} : { cause }),
  });
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  const pg = findPgError(err);
  return pg?.code === '23505' && pg.constraint === constraint;
}

/** Insert an organization. A duplicate code becomes a clear 409, not a database error. */
export async function insertOrganization(
  exec: DbExecutor,
  values: { code: string; name: string },
): Promise<{ id: string; code: string; name: string }> {
  try {
    const [row] = await exec
      .insert(organizations)
      .values(values)
      .returning({ id: organizations.id, code: organizations.code, name: organizations.name });
    if (!row) throw new Error('insert into organizations returned no row');
    return row;
  } catch (err) {
    if (isUniqueViolation(err, 'organizations_code_uq')) {
      throw duplicateOrganizationError(values.code, err);
    }
    throw err;
  }
}

/**
 * Create a NEW user with a temporary password and make them a member of `orgId`.
 *
 * Emails are unique across the whole system (one login per person). An email that already
 * has an account is refused with EMAIL_TAKEN, even if that account belongs to another
 * organization: an organization admin must never be able to pull someone else's account into
 * their organization, nor learn anything else about it.
 *
 * The SELECT gives the friendly answer in the normal case; the UNIQUE index
 * (users_email_lower_uq) still decides when two requests race with the same email.
 */
export async function insertUserWithMembership(
  exec: DbExecutor,
  values: {
    orgId: string;
    email: string;
    displayName: string;
    role: Role;
    credential: TemporaryCredential;
  },
): Promise<{ userId: string }> {
  if (await findUserByEmail(exec, values.email)) throw emailTakenError();
  try {
    const [user] = await exec
      .insert(users)
      .values({
        email: values.email,
        displayName: values.displayName,
        passwordHash: values.credential.passwordHash,
        mustChangePassword: true,
      })
      .returning({ id: users.id });
    if (!user) throw new Error('insert into users returned no row');
    await exec.insert(memberships).values({
      orgId: values.orgId,
      userId: user.id,
      role: values.role,
    });
    return { userId: user.id };
  } catch (err) {
    if (isUniqueViolation(err, 'users_email_lower_uq')) throw emailTakenError(err);
    throw err;
  }
}
