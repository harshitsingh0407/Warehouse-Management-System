import type { RequestHandler } from 'express';
import type { Permission } from '@wms/shared';
import { ForbiddenError } from '../lib/errors.js';
import { getAuth } from './authenticate.js';

/**
 * Route guard: the caller must hold ALL listed permissions, else 403 FORBIDDEN.
 * Mount after `authenticate`:
 *
 *   router.get('/members', requirePermission(Permission.USERS_READ), controller.list);
 *
 * The check lives on the route, visible next to the URL it protects, so a reviewer can see
 * every endpoint's access rule in the routes file.
 */
/**
 * Marks a middleware as an access guard, so the route-guard test (route-guards.test.ts) can
 * prove that every API route has one, without trusting function names.
 */
export const GUARD = Symbol.for('wms.guard');
export type GuardKind = 'authenticate' | 'permission';

export function markGuard<T extends RequestHandler>(fn: T, kind: GuardKind): T {
  return Object.assign(fn, { [GUARD]: kind });
}

export function guardKind(fn: unknown): GuardKind | undefined {
  if (typeof fn !== 'function') return undefined;
  return (fn as { [GUARD]?: GuardKind })[GUARD];
}

export function requirePermission(...required: Permission[]): RequestHandler {
  return markGuard((_req, res, next) => {
    const auth = getAuth(res);
    const missing = required.filter((p) => !auth.permissions.includes(p));
    if (missing.length > 0) {
      next(
        new ForbiddenError({
          detail: "You don't have permission to perform this action.",
          context: { missing, role: auth.role }, // logs only
        }),
      );
      return;
    }
    next();
  }, 'permission');
}

/**
 * Route guard: the caller must hold AT LEAST ONE of the listed permissions. Used where one URL
 * serves several kinds of work (e.g. /tasks: putaway is inbound work, picking outbound work);
 * the service then checks the permission for the specific record.
 */
export function requireAnyPermission(...anyOf: Permission[]): RequestHandler {
  return markGuard((_req, res, next) => {
    const auth = getAuth(res);
    if (!anyOf.some((p) => auth.permissions.includes(p))) {
      next(
        new ForbiddenError({
          detail: "You don't have permission to perform this action.",
          context: { anyOf, role: auth.role }, // logs only
        }),
      );
      return;
    }
    next();
  }, 'permission');
}
