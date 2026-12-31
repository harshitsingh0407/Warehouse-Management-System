import type { CookieOptions, RequestHandler, Response } from 'express';
import type { ChangePasswordRequest, LoginRequest } from '@wms/shared';
import type { Config } from '../../config/env.js';
import { getAuth } from '../../middleware/authenticate.js';
import { validated } from '../../middleware/validate.js';
import { requestContext } from '../../lib/request-context.js';
import type { AuthService, IssuedSession } from './auth.service.js';

export const REFRESH_COOKIE = 'wms_rt';

/**
 * Refresh-cookie attributes, each one a defence:
 *  - httpOnly       JavaScript can't read it → an XSS bug can't steal the long-lived token
 *  - secure         sent over HTTPS only (production)
 *  - sameSite=strict  never sent on requests started by other sites → blocks CSRF
 *  - path=/api/v1/auth  sent ONLY to the auth endpoints, not with every API call
 * The SPA and API share one origin (Vite proxy locally, Netlify proxy in production), which
 * is what makes a strict same-site cookie possible.
 */
function cookieOptions(config: Pick<Config, 'COOKIE_SECURE'>): CookieOptions {
  return { httpOnly: true, secure: config.COOKIE_SECURE, sameSite: 'strict', path: '/api/v1/auth' };
}

export function createAuthController(service: AuthService, config: Pick<Config, 'COOKIE_SECURE'>) {
  const options = cookieOptions(config);

  function sendSession(res: Response, issued: IssuedSession): void {
    res.cookie(REFRESH_COOKIE, issued.refreshToken, {
      ...options,
      expires: issued.refreshExpiresAt,
    });
    // Token responses must never be cached by browsers or proxies (RFC 6749 §5.1).
    res.set('Cache-Control', 'no-store');
    res.json(issued.body);
  }

  function readCookie(req: Parameters<RequestHandler>[0]): string | undefined {
    const value: unknown = req.cookies?.[REFRESH_COOKIE];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }

  /** POST /auth/login */
  const login: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: LoginRequest }>(res);
    sendSession(res, await service.login(body, requestContext(req, res)));
  };

  /** POST /auth/refresh — called on page load and whenever the access token expires. */
  const refresh: RequestHandler = async (req, res) => {
    try {
      sendSession(res, await service.refresh(readCookie(req), requestContext(req, res)));
    } catch (err) {
      res.clearCookie(REFRESH_COOKIE, options); // a dead token: remove it from the browser
      throw err;
    }
  };

  /** POST /auth/logout — always 204, even without a cookie (idempotent). */
  const logout: RequestHandler = async (req, res) => {
    await service.logout(readCookie(req), requestContext(req, res));
    res.clearCookie(REFRESH_COOKIE, options);
    res.status(204).end();
  };

  /** GET /auth/me */
  const me: RequestHandler = async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await service.me(getAuth(res)));
  };

  /**
   * POST /auth/change-password — answers like login (new session: cookie + body), because
   * changing the password ends every old session, this one included.
   */
  const changePassword: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: ChangePasswordRequest }>(res);
    sendSession(res, await service.changePassword(getAuth(res), body, requestContext(req, res)));
  };

  return { login, refresh, logout, me, changePassword };
}
