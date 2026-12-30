import { Router } from 'express';
import type { createHealthController } from './health.controller.js';

type HealthController = ReturnType<typeof createHealthController>;

/** Infrastructure probes, mounted at /health (outside /api: no auth, no rate limit). */
export function healthProbeRoutes(controller: HealthController): Router {
  const router = Router();
  router.get('/live', controller.live);
  router.get('/ready', controller.ready);
  return router;
}

/** Public API route, mounted under /api/v1. */
export function healthApiRoutes(controller: HealthController): Router {
  const router = Router();
  router.get('/health', controller.status);
  return router;
}
