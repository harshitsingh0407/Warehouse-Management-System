import { Router, type RequestHandler } from 'express';
import { LoginRequestSchema } from '@wms/shared';
import { validate } from '../../middleware/validate.js';
import type { createAuthController } from './auth.controller.js';

type AuthController = ReturnType<typeof createAuthController>;

/**
 * /api/v1/auth/*
 *   POST /login    public, strict rate limit, body validated by the SHARED schema
 *   POST /refresh  public (the httpOnly cookie is the credential)
 *   POST /logout   public (idempotent)
 *   GET  /me       requires an access token
 */
export function authRoutes(
  controller: AuthController,
  guards: { loginRateLimit: RequestHandler; authenticate: RequestHandler },
): Router {
  const router = Router();
  router.post(
    '/login',
    guards.loginRateLimit,
    validate({ body: LoginRequestSchema }),
    controller.login,
  );
  router.post('/refresh', controller.refresh);
  router.post('/logout', controller.logout);
  router.get('/me', guards.authenticate, controller.me);
  return router;
}
