import type { RequestHandler, Response } from 'express';
import { ErrorCode, permissionsForRole, type Permission } from '@wms/shared';
import { ForbiddenError, UnauthenticatedError } from '../lib/errors.js';
import type { AccessClaims, TokenService } from '../modules/auth/tokens.js';
import { markGuard } from './require-permission.js';

/**
 * The verified identity of the caller, available to every handler behind `authenticate`.
 * `orgId` IS the tenant scope: every repository query for tenant data filters by it
 * (ADR-0006). It comes from the signed token, never from the URL or body, so a user cannot
 * ask for another organization's data by editing a request.
 */
export interface AuthContext extends AccessClaims {
  permissions: readonly Permission[];
}

// Teach TypeScript that res.locals may carry `auth` (Express merges this global interface).
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      auth?: AuthContext;
    }
  }
}

export interface AuthenticateOptions {
  /**
   * Accept a token of a user who still has a temporary password (ADR-0032). Only the routes
   * that let them set their own password use this: GET /auth/me and POST /auth/change-password.
   * Everything else answers 403 PASSWORD_CHANGE_REQUIRED until the password is changed.
   */
  allowPendingPasswordChange?: boolean;
}

/**
 * Require a valid access token: `Authorization: Bearer <jwt>`.
 *  - valid   → res.locals.auth is set; the request logger gains userId/orgId
 *  - missing → 401 UNAUTHENTICATED
 *  - expired → 401 TOKEN_EXPIRED (the web app refreshes and retries transparently)
 *  - temporary password still in use → 403 PASSWORD_CHANGE_REQUIRED (unless allowed above)
 * Pure signature check: no database query, so it costs microseconds at any scale.
 */
export function authenticate(
  tokens: TokenService,
  options: AuthenticateOptions = {},
): RequestHandler {
  return markGuard(async (req, res, next) => {
    const header = req.get('authorization');
    const match = header ? /^Bearer ([^\s]+)$/i.exec(header) : null;
    if (!match?.[1]) {
      next(
        new UnauthenticatedError(ErrorCode.UNAUTHENTICATED, {
          detail: 'Sign in to access this resource.',
        }),
      );
      return;
    }

    const claims = await tokens.verifyAccessToken(match[1]); // throws typed 401s
    res.locals.auth = { ...claims, permissions: permissionsForRole(claims.role) };
    // From here on, every log line of this request says who and which tenant.
    req.log = req.log.child({ userId: claims.userId, orgId: claims.orgId });

    if (claims.mustChangePassword && !options.allowPendingPasswordChange) {
      next(
        new ForbiddenError({
          code: ErrorCode.PASSWORD_CHANGE_REQUIRED,
          detail: 'Set your own password before continuing.',
        }),
      );
      return;
    }
    next();
  }, 'authenticate');
}

/** Typed access to the auth context inside handlers mounted behind `authenticate`. */
export function getAuth(res: Response): AuthContext {
  const auth = res.locals.auth;
  if (!auth) throw new Error('getAuth() used on a route without authenticate()');
  return auth;
}
