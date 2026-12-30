import { Router, type RequestHandler } from 'express';
import { Permission, type MemberListResponse } from '@wms/shared';
import type { Db } from '../../db/client.js';
import { getAuth } from '../../middleware/authenticate.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { listMembers } from './org.repository.js';

/**
 * Organization module (small, so service + controller + routes live together; split into
 * files when it grows). GET /api/v1/org/members demonstrates the full protected-route chain:
 *
 *   authenticate (JWT → orgId) → requirePermission(users:read) → service (orgId) → SQL WHERE org_id
 */
export function createOrgService(db: Db) {
  return {
    async listMembers(orgId: string): Promise<MemberListResponse> {
      const rows = await listMembers(db, orgId);
      return {
        data: rows.map((r) => ({ ...r, lastLoginAt: r.lastLoginAt?.toISOString() ?? null })),
      };
    },
  };
}

export function orgRoutes(service: ReturnType<typeof createOrgService>): Router {
  const router = Router();
  const list: RequestHandler = async (_req, res) => {
    res.json(await service.listMembers(getAuth(res).orgId));
  };
  router.get('/members', requirePermission(Permission.USERS_READ), list);
  return router;
}
