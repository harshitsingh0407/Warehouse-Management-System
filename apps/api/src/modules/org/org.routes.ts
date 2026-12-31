import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  CreateMemberRequestSchema,
  Permission,
  UpdateMemberRequestSchema,
  type CreateMemberRequest,
  type UpdateMemberRequest,
} from '@wms/shared';
import { requestContext } from '../../lib/request-context.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { validate, validated } from '../../middleware/validate.js';
import type { OrgService } from './org.service.js';

const MemberParamsSchema = z.object({ userId: z.uuid('Invalid user id') });
type MemberParams = z.infer<typeof MemberParamsSchema>;

/**
 * /api/v1/org — mounted behind `authenticate` in app.ts. Data flow of every route:
 *
 *   authenticate (JWT → orgId) → requirePermission → validate → service (orgId) → SQL WHERE org_id
 *
 *   GET   /members                          users:read   (manager, admin)
 *   POST  /members                          users:manage (admin)  → 201 + temporary password
 *   PATCH /members/:userId                  users:manage          { role }
 *   POST  /members/:userId/deactivate       users:manage
 *   POST  /members/:userId/reactivate       users:manage
 *   POST  /members/:userId/reset-password   users:manage          → temporary password
 *
 * Responses that carry a temporary password are `Cache-Control: no-store`: no browser or proxy
 * may keep a copy (ADR-0032).
 */
export function orgRoutes(service: OrgService): Router {
  const router = Router();
  const manage = requirePermission(Permission.USERS_MANAGE);
  const memberParams = validate({ params: MemberParamsSchema });

  const list: RequestHandler = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await service.listMembers(requestContext(req, res)));
  };

  const create: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: CreateMemberRequest }>(res);
    const result = await service.createMember(requestContext(req, res), body);
    res.set('Cache-Control', 'no-store');
    res.status(201).json(result);
  };

  const update: RequestHandler = async (req, res) => {
    const { params, body } = validated<{ params: MemberParams; body: UpdateMemberRequest }>(res);
    res.json(await service.changeRole(requestContext(req, res), params.userId, body.role));
  };

  const deactivate: RequestHandler = async (req, res) => {
    const { params } = validated<{ params: MemberParams }>(res);
    res.json(await service.deactivate(requestContext(req, res), params.userId));
  };

  const reactivate: RequestHandler = async (req, res) => {
    const { params } = validated<{ params: MemberParams }>(res);
    res.json(await service.reactivate(requestContext(req, res), params.userId));
  };

  const resetPassword: RequestHandler = async (req, res) => {
    const { params } = validated<{ params: MemberParams }>(res);
    const result = await service.resetPassword(requestContext(req, res), params.userId);
    res.set('Cache-Control', 'no-store');
    res.json(result);
  };

  router.get('/members', requirePermission(Permission.USERS_READ), list);
  router.post('/members', manage, validate({ body: CreateMemberRequestSchema }), create);
  router.patch(
    '/members/:userId',
    manage,
    validate({ params: MemberParamsSchema, body: UpdateMemberRequestSchema }),
    update,
  );
  router.post('/members/:userId/deactivate', manage, memberParams, deactivate);
  router.post('/members/:userId/reactivate', manage, memberParams, reactivate);
  router.post('/members/:userId/reset-password', manage, memberParams, resetPassword);
  return router;
}
