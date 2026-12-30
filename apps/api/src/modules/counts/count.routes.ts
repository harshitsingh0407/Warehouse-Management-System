import { Router, type RequestHandler } from 'express';
import {
  CountListQuerySchema,
  CreateCountSchema,
  Permission,
  RecountSchema,
  type CountListQuery,
  type CreateCount,
  type Recount,
} from '@wms/shared';
import type { Db } from '../../db/client.js';
import { IdParamsSchema, VersionBodySchema } from '../../lib/params.js';
import { requestContext } from '../../lib/request-context.js';
import { idempotency } from '../../middleware/idempotency.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { validate, validated } from '../../middleware/validate.js';
import type { CountService } from './count.service.js';

/**
 * /api/v1/counts — mounted behind `authenticate` in app.ts.
 *
 *   GET   /               counts:read      list (status, warehouse, q; keyset)
 *   GET   /:id            counts:read      bins + lines (expected / variance only with counts:approve)
 *   POST  /               counts:approve   create (COUNTING) + one COUNT task per bin
 *   POST  /:id/recount    counts:approve   REVIEW → COUNTING for chosen bins    [Idempotency-Key]
 *   POST  /:id/approve    counts:approve   REVIEW → CLOSED, posts adjustments   [Idempotency-Key]
 *   POST  /:id/cancel     counts:approve   → CANCELLED                          [Idempotency-Key]
 *
 * Counting itself is POST /tasks/:id/complete on a COUNT task (counts:perform).
 * Create needs no key: a double click makes a second count whose bins are already in the first,
 * so it is refused with BIN_ALREADY_IN_COUNT instead of silently doubling the work.
 */
export function countRoutes(service: CountService, db: Db): Router {
  const router = Router();
  const onceOnly = idempotency(db);
  const read = requirePermission(Permission.COUNTS_READ);
  const approve = requirePermission(Permission.COUNTS_APPROVE);
  const withVersion = validate({ params: IdParamsSchema, body: VersionBodySchema });
  type IdParams = { params: { id: string } };

  const list: RequestHandler = async (req, res) => {
    const { query } = validated<{ query: CountListQuery }>(res);
    res.json(await service.list(requestContext(req, res), query));
  };
  const getOne: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.get(requestContext(req, res), params.id));
  };
  const create: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: CreateCount }>(res);
    const count = await service.create(requestContext(req, res), body);
    res.status(201).location(`/api/v1/counts/${count.id}`).json(count);
  };
  const recount: RequestHandler = async (req, res) => {
    const { params, body } = validated<IdParams & { body: Recount }>(res);
    res.json(await service.recount(requestContext(req, res), params.id, body));
  };
  const approveOne: RequestHandler = async (req, res) => {
    const { params, body } = validated<IdParams & { body: { version: number } }>(res);
    res.json(await service.approve(requestContext(req, res), params.id, body.version));
  };
  const cancel: RequestHandler = async (req, res) => {
    const { params, body } = validated<IdParams & { body: { version: number } }>(res);
    res.json(await service.cancel(requestContext(req, res), params.id, body.version));
  };

  router.get('/', read, validate({ query: CountListQuerySchema }), list);
  router.get('/:id', read, validate({ params: IdParamsSchema }), getOne);
  router.post('/', approve, validate({ body: CreateCountSchema }), create);
  router.post(
    '/:id/recount',
    approve,
    validate({ params: IdParamsSchema, body: RecountSchema }),
    onceOnly,
    recount,
  );
  router.post('/:id/approve', approve, withVersion, onceOnly, approveOne);
  router.post('/:id/cancel', approve, withVersion, onceOnly, cancel);
  return router;
}
