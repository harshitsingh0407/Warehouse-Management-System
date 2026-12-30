import type { RequestHandler } from 'express';
import type { LivenessResponse } from '@wms/shared';
import type { HealthService } from './health.service.js';

/**
 * Controller layer: translate between HTTP and the service. It decides status codes and
 * response shape; it contains no business rules and never touches the database.
 */
export function createHealthController(service: HealthService) {
  /** GET /health/live — "is the process alive?" No dependency checks: must never be slow. */
  const live: RequestHandler = (_req, res) => {
    const body: LivenessResponse = { status: 'ok' };
    res.json(body);
  };

  /**
   * GET /health/ready — "can this instance serve traffic?" Load balancers / Render / Docker
   * stop routing to an instance that returns 503 here, without restarting it.
   */
  const ready: RequestHandler = async (_req, res) => {
    const health = await service.readiness();
    res.status(health.status === 'ok' ? 200 : 503).json(health);
  };

  /**
   * GET /api/v1/health — same data for humans (the web status page). Always 200: the request
   * itself succeeded; the body's `status` says whether the system is ok or degraded.
   */
  const status: RequestHandler = async (_req, res) => {
    res.json(await service.readiness());
  };

  return { live, ready, status };
}
