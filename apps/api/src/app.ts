import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import type { Config } from './config/env.js';
import type { Db } from './db/client.js';
import type { Logger } from './lib/logger.js';
import { authenticate } from './middleware/authenticate.js';
import { errorHandler } from './middleware/error-handler.js';
import { httpLogger } from './middleware/http-logger.js';
import { notFound } from './middleware/not-found.js';
import {
  apiRateLimit,
  authenticated,
  clientErrorRateLimit,
  corsPolicy,
  loginRateLimit,
  passwordChangeRateLimit,
  securityHeaders,
  userRateLimit,
} from './middleware/security.js';
import { auditRoutes } from './modules/audit/audit.routes.js';
import { createAuditService } from './modules/audit/audit.service.js';
import { createAuthController } from './modules/auth/auth.controller.js';
import { clientErrorRoutes } from './modules/client-errors/client-errors.routes.js';
import { countRoutes } from './modules/counts/count.routes.js';
import { createCountService } from './modules/counts/count.service.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createTokenService } from './modules/auth/tokens.js';
import { dashboardRoutes } from './modules/dashboard/dashboard.routes.js';
import { createDashboardService } from './modules/dashboard/dashboard.service.js';
import { createHealthController } from './modules/health/health.controller.js';
import { healthApiRoutes, healthProbeRoutes } from './modules/health/health.routes.js';
import { createHealthService } from './modules/health/health.service.js';
import { inboundRoutes } from './modules/inbound/inbound.routes.js';
import { createInboundService } from './modules/inbound/inbound.service.js';
import { inventoryRoutes } from './modules/inventory/inventory.routes.js';
import { createInventoryService } from './modules/inventory/inventory.service.js';
import { masterDataRouters } from './modules/masterdata/masterdata.module.js';
import { orgRoutes } from './modules/org/org.routes.js';
import { createOrgService } from './modules/org/org.service.js';
import { outboundRoutes } from './modules/outbound/outbound.routes.js';
import { createOutboundService } from './modules/outbound/outbound.service.js';
import { taskRoutes } from './modules/tasks/task.routes.js';
import { createTaskService } from './modules/tasks/task.service.js';

/** Everything the app needs from the outside world. Tests pass fakes; server.ts passes real ones. */
export interface AppDeps {
  config: Config;
  logger: Logger;
  db: Db;
  pingDatabase: () => Promise<void>;
  /** Clock, injectable so tests can move time forward (token expiry). */
  now?: () => Date;
}

/**
 * Build the Express application (no network listening here — that is server.ts).
 * Keeping construction separate from listening lets Supertest drive the app in-process.
 *
 * Middleware order matters: each request flows top to bottom.
 */
export function createApp({ config, logger, db, pingDatabase, now }: AppDeps): Express {
  const app = express();

  // Behind Netlify + Render, the client IP is in X-Forwarded-For. Trust exactly N hops,
  // otherwise any client could spoof its IP and bypass the rate limiter.
  app.set('trust proxy', config.TRUST_PROXY);
  app.disable('x-powered-by');

  // 1. Request id + access log (first, so even rejected requests are traced)
  app.use(httpLogger(logger));
  // 2. Security headers and CORS
  app.use(securityHeaders());
  app.use(corsPolicy(config));
  // 3. Body + cookie parsing. JSON size is capped (protects memory); cookies are needed only
  //    for the refresh token (path-scoped to /api/v1/auth, so other routes never receive it).
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // --- Composition root: build services from their dependencies, then controllers ---
  const tokens = createTokenService(config, now);
  // Verify the token, then count the request against that user's budget (ADR-0028).
  const requireAuth = authenticated(authenticate(tokens), userRateLimit(config));
  // Same, but also lets in a user who still has a temporary password (ADR-0032): used only
  // by GET /auth/me and POST /auth/change-password. Every other route uses requireAuth,
  // which answers 403 PASSWORD_CHANGE_REQUIRED for such a user.
  const requireAuthAllowingPasswordChange = authenticated(
    authenticate(tokens, { allowPendingPasswordChange: true }),
    userRateLimit(config),
  );
  const healthController = createHealthController(
    createHealthService({ pingDatabase, config, logger }),
  );
  const authController = createAuthController(
    createAuthService({ db, tokens, config, ...(now ? { now } : {}) }),
    config,
  );
  const orgService = createOrgService(db, now);

  // 4. Infrastructure probes: no rate limit, no auth
  app.use('/health', healthProbeRoutes(healthController));

  // 5. Versioned API: rate limited. Public routes first, then everything behind authenticate.
  const api = express.Router();
  api.use(apiRateLimit(config));
  api.use(healthApiRoutes(healthController));
  api.use(
    '/auth',
    authRoutes(authController, {
      loginRateLimit: loginRateLimit(config),
      authenticateAllowingPasswordChange: requireAuthAllowingPasswordChange,
      passwordChangeRateLimit: passwordChangeRateLimit(),
    }),
  );
  // Protected modules: each mount point states its guard explicitly. Mounting authenticate
  // per module (not router-wide) keeps unknown URLs a clean 404 instead of a misleading 401.
  api.use('/org', requireAuth, orgRoutes(orgService));
  for (const [path, router] of Object.entries(masterDataRouters(db))) {
    api.use(path, requireAuth, router);
  }
  api.use('/inventory', requireAuth, inventoryRoutes(createInventoryService(db), db));
  api.use('/asns', requireAuth, inboundRoutes(createInboundService(db), db));
  api.use('/orders', requireAuth, outboundRoutes(createOutboundService(db), db));
  api.use('/tasks', requireAuth, taskRoutes(createTaskService(db), db));
  api.use('/counts', requireAuth, countRoutes(createCountService(db), db));
  api.use('/dashboard', requireAuth, dashboardRoutes(createDashboardService(db, now)));
  api.use('/audit', requireAuth, auditRoutes(createAuditService(db)));
  // Public on purpose (crashes happen on the login page too); size-capped and rate-limited.
  api.use('/client-errors', clientErrorRoutes({ tokens, rateLimit: clientErrorRateLimit(config) }));
  app.use('/api/v1', api);

  // 6. Nothing matched → 404 problem+json; then the single error handler (always last)
  app.use(notFound);
  app.use(errorHandler);

  return app;
}
