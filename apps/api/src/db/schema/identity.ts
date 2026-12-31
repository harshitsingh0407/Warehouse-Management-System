import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './columns.js';

/**
 * Identity & tenancy tables.
 *
 *   organizations 1───* memberships *───1 users
 *         │                                 │
 *         └──────────* refresh_tokens *─────┘
 *
 * An ORGANIZATION is a tenant (one client company). A USER is a person (one login, one
 * password). A MEMBERSHIP says "this user may work in this organization with this role".
 * Keeping users global (not per-org) lets one consultant or 3PL employee work for several
 * clients with one login, choosing the organization at sign-in.
 */

export const organizations = pgTable(
  'organizations',
  {
    id: id(),
    /** Short human code used at login and in URLs/logs, e.g. "ACME". */
    code: text('code').notNull(),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('organizations_code_uq').on(t.code),
    check('organizations_code_format_ck', sql`${t.code} ~ '^[A-Z0-9_-]{2,32}$'`),
  ],
);

export const users = pgTable(
  'users',
  {
    id: id(),
    /** Stored as typed; uniqueness and lookups are case-insensitive (see index below). */
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    /** argon2id PHC string ("$argon2id$v=19$m=...") — includes its own salt and parameters. */
    passwordHash: text('password_hash').notNull(),
    /**
     * Account-wide switch (all organizations). Organization admins never change it: they
     * deactivate a MEMBERSHIP instead (memberships.is_active), because a user may also work
     * for other organizations (ADR-0032).
     */
    isActive: boolean('is_active').notNull().default(true),
    /**
     * True while the password is a generated temporary one (set by `pnpm org:create`, by an
     * admin adding a member or resetting a password). Until the user sets their own, the API
     * only allows /auth/me, /auth/change-password and /auth/logout (ADR-0032).
     */
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    /** When the user last set their own password (null: never, e.g. seeded demo users). */
    passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Expression index: "Admin@X.com" and "admin@x.com" are the same account, and
    // WHERE lower(email) = $1 uses this index instead of scanning the table.
    uniqueIndex('users_email_lower_uq').on(sql`lower(${t.email})`),
  ],
);

export const ROLES = ['admin', 'manager', 'operator', 'viewer'] as const;

export const memberships = pgTable(
  'memberships',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** text + CHECK instead of a Postgres ENUM: adding a role later is a simple migration. */
    role: text('role', { enum: ROLES }).notNull(),
    /**
     * Deactivation is per organization: a deactivated member can't sign in to THIS
     * organization (and their next token refresh here fails), while their history and any
     * other organization's access stay untouched. Rows are never deleted (ADR-0032).
     */
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId], name: 'memberships_pk' }),
    index('memberships_user_idx').on(t.userId),
    // "How many active admins does this organization have?" — the last-admin guard runs this
    // (and locks the rows it finds) on every role change and deactivation.
    index('memberships_active_admins_idx')
      .on(t.orgId)
      .where(sql`${t.role} = 'admin' AND ${t.isActive}`),
    check('memberships_role_ck', sql`${t.role} IN ('admin', 'manager', 'operator', 'viewer')`),
  ],
);

/**
 * Why a refresh token stopped working. `password_changed` / `password_reset` (ADR-0032) end
 * every session of a user whose password changed, so a stolen session can't outlive it.
 */
export const REVOKE_REASONS = [
  'rotated',
  'logout',
  'reuse_detected',
  'access_revoked',
  'password_changed',
  'password_reset',
] as const;
export type RevokeReason = (typeof REVOKE_REASONS)[number];

/**
 * Refresh tokens (ADR-0004). Only the SHA-256 hash is stored: a database leak does not leak
 * usable tokens. Each login starts a FAMILY; every refresh replaces the token with a new one
 * in the same family (rotation). Presenting an already-rotated token means it was copied:
 * the whole family is revoked (reuse detection).
 */
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** One family per login session. Also used as the session id (`sid`) in access tokens. */
    familyId: uuid('family_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason', { enum: REVOKE_REASONS }),
    replacedById: uuid('replaced_by_id'),
    createdByIp: text('created_by_ip'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('refresh_tokens_hash_uq').on(t.tokenHash),
    index('refresh_tokens_family_idx').on(t.familyId),
    index('refresh_tokens_user_idx').on(t.userId),
    check(
      'refresh_tokens_revoked_ck',
      sql`(${t.revokedAt} IS NULL) = (${t.revokedReason} IS NULL)`,
    ),
  ],
);
