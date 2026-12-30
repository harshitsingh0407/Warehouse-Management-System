import { ErrorCode } from '@wms/shared';
import { BusinessRuleError, ConflictError, NotFoundError, type AppError } from './errors.js';
import { findPgError } from './pg-errors.js';
import type { RequestContext } from './request-context.js';

/**
 * Small, shared building blocks for the domain services (master data, inventory, and the
 * workflow modules after them): who is calling (tenant), and the typed errors every module
 * raises the same way. Moved here from masterdata/common in Phase 4 once a second module used them.
 */

/** The tenant and user of an authenticated request. Every query filters by `orgId` (ADR-0006). */
export function tenantOf(ctx: RequestContext): { orgId: string; userId: string } {
  if (!ctx.auth) throw new Error('domain service called without an authenticated context');
  return { orgId: ctx.auth.orgId, userId: ctx.auth.userId };
}

/**
 * 404 for a record that doesn't exist IN THIS TENANT. Another organization's record gives the
 * very same answer, so ids can't be probed across tenants.
 */
export function notFound(entity: string): NotFoundError {
  return new NotFoundError(ErrorCode.NOT_FOUND, { detail: `${entity} not found.` });
}

/**
 * Optimistic concurrency (ADR-0013). The client sends the `version` it last read; if someone
 * saved in between, the numbers differ and we refuse instead of silently overwriting their
 * change ("lost update"). The client reloads, sees the new values, and decides.
 */
export function assertVersion(entity: string, current: number, expected: number): void {
  if (current !== expected) {
    throw new ConflictError(ErrorCode.STALE_VERSION, {
      detail: `This ${entity.toLowerCase()} was changed by someone else (version ${current}, you had ${expected}). Reload and try again.`,
      context: { current, expected },
    });
  }
}

/** 422: a referenced record (warehouse, parent, home bin) is not in this organization. */
export function referenceNotFound(path: string, message: string): BusinessRuleError {
  return new BusinessRuleError(ErrorCode.REFERENCE_NOT_FOUND, {
    detail: message,
    errors: [{ path, message }],
  });
}

/** 422 with one field error and the given code. */
export function ruleViolation(code: string, path: string, message: string): BusinessRuleError {
  return new BusinessRuleError(code, { detail: message, errors: [{ path, message }] });
}

/**
 * If `err` is the UNIQUE violation of `constraint`, return a friendly 409 DUPLICATE_CODE that
 * points at the right field; otherwise undefined (the caller rethrows the original error).
 *
 * We rely on the database constraint instead of "SELECT first, then INSERT": two requests
 * creating the same code at the same moment would both pass a SELECT check, but only one can
 * pass the UNIQUE index.
 */
export function duplicateError(
  err: unknown,
  constraint: string,
  path: string,
  message: string,
): AppError | undefined {
  const pg = findPgError(err);
  if (pg?.code === '23505' && pg.constraint === constraint) {
    return new ConflictError(ErrorCode.DUPLICATE_CODE, {
      detail: message,
      errors: [{ path, message }],
      cause: err,
    });
  }
  return undefined;
}

export function iso(date: Date): string {
  return date.toISOString();
}

/** Where a change came from, kept in the audit row. */
export type ChangeSource = 'api' | 'import';
