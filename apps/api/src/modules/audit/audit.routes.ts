import { Router, type RequestHandler } from 'express';
import { AuditListQuerySchema, Permission, type AuditListQuery } from '@wms/shared';
import { requestContext } from '../../lib/request-context.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { validate, validated } from '../../middleware/validate.js';
import type { AuditService } from './audit.service.js';

/**
 * /api/v1/audit — mounted behind `authenticate` in app.ts (Phase 10).
 *
 *   GET /   audit:read (manager, admin)   ?action=&entityType=&entityId=&actorUserId=&from=&to=
 *
 * Read-only. There is no POST/PATCH/DELETE: audit rows are written by the services, inside the
 * transaction of the change they describe, and the database refuses edits.
 */
export function auditRoutes(service: AuditService): Router {
  const router = Router();
  const list: RequestHandler = async (req, res) => {
    const { query } = validated<{ query: AuditListQuery }>(res);
    res.set('Cache-Control', 'no-store');
    res.json(await service.list(requestContext(req, res), query));
  };
  router.get(
    '/',
    requirePermission(Permission.AUDIT_READ),
    validate({ query: AuditListQuerySchema }),
    list,
  );
  return router;
}
