import { Router, type RequestHandler } from 'express';
import { ChangePasswordRequestSchema, LoginRequestSchema } from '@wms/shared';
import { validate } from '../../middleware/validate.js';
import type { createAuthController } from './auth.controller.js';

type AuthController = ReturnType<typeof createAuthController>;

/**
 * /api/v1/auth/*
 *   POST /login            public, strict rate limit, body validated by the SHARED schema
 *   POST /refresh          public (the httpOnly cookie is the credential)
 *   POST /logout           public (idempotent)
 *   GET  /me               signed in (also while a temporary password is pending)
 *   POST /change-password  signed in (also while pending), own rate limit (ADR-0032)
 */
export function authRoutes(
  controller: AuthController,
  guards: {
    loginRateLimit: RequestHandler;
    /** authenticate that ALSO accepts a token with a pending password change. */
    authenticateAllowingPasswordChange: RequestHandler;
    passwordChangeRateLimit: RequestHandler;
  },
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
  router.get('/me', guards.authenticateAllowingPasswordChange, controller.me);
  router.post(
    '/change-password',
    guards.authenticateAllowingPasswordChange,
    guards.passwordChangeRateLimit,
    validate({ body: ChangePasswordRequestSchema }),
    controller.changePassword,
  );
  return router;
}
