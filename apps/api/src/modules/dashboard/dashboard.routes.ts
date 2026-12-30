import { Router, type RequestHandler } from 'express';
import { DashboardQuerySchema, Permission, type DashboardQuery } from '@wms/shared';
import { requestContext } from '../../lib/request-context.js';
import { requireAnyPermission } from '../../middleware/require-permission.js';
import { validate, validated } from '../../middleware/validate.js';
import type { DashboardService } from './dashboard.service.js';

/**
 * /api/v1/dashboard — mounted behind `authenticate` in app.ts (Phase 9).
 *
 *   GET /?warehouseId=…   any read permission   the manager's landing page in one response
 *
 * The route lets in anyone who may read SOMETHING; the service then decides section by
 * section (inventory:read → stock + movements, inbound:read → inbound, …). A section the
 * caller may not read is left out of the response entirely.
 */
export function dashboardRoutes(service: DashboardService): Router {
  const router = Router();
  const anyRead = requireAnyPermission(
    Permission.INVENTORY_READ,
    Permission.INBOUND_READ,
    Permission.OUTBOUND_READ,
    Permission.COUNTS_READ,
  );

  const summary: RequestHandler = async (req, res) => {
    const { query } = validated<{ query: DashboardQuery }>(res);
    // Private: per user and tenant. A short max-age lets the browser reuse an answer when the
    // user flips back to the tab within seconds, without ever sharing it through a proxy.
    res.set('Cache-Control', 'private, max-age=10');
    res.json(await service.summary(requestContext(req, res), query));
  };

  router.get('/', anyRead, validate({ query: DashboardQuerySchema }), summary);
  return router;
}
