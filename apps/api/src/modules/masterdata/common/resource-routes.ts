import { Router, type RequestHandler } from 'express';
import type { z } from 'zod';
import { Permission, type ListResponse } from '@wms/shared';
import { IdParamsSchema } from '../../../lib/params.js';
import { requestContext, type RequestContext } from '../../../lib/request-context.js';
import { requirePermission } from '../../../middleware/require-permission.js';
import { validate, validated } from '../../../middleware/validate.js';

/**
 * The four master-data resources (warehouses, locations, items, partners) expose the same
 * REST shape, so one routes + controller factory serves them all:
 *
 *   GET    /             list  (master-data:read)    ?q=&limit=&cursor=&isActive=…
 *   GET    /:id          one   (master-data:read)
 *   POST   /             create (master-data:manage) → 201 + Location header
 *   PATCH  /:id          update (master-data:manage) body carries `version` (ADR-0013)
 *
 * There is no DELETE: master data is deactivated (`isActive: false`) because receipts, stock
 * and orders keep pointing at it. The controller layer is deliberately thin: validate input
 * (shared Zod schemas), build the RequestContext, call the service, shape the HTTP response.
 */
export interface ResourceService<TView extends { id: string }, TCreate, TUpdate, TQuery> {
  list(ctx: RequestContext, query: TQuery): Promise<ListResponse<TView>>;
  get(ctx: RequestContext, id: string): Promise<TView>;
  create(ctx: RequestContext, input: TCreate): Promise<TView>;
  update(ctx: RequestContext, id: string, input: TUpdate): Promise<TView>;
}

export function resourceRoutes<TView extends { id: string }, TCreate, TUpdate, TQuery>(options: {
  /** Mount path under /api/v1, used for the Location header, e.g. "/warehouses". */
  basePath: string;
  service: ResourceService<TView, TCreate, TUpdate, TQuery>;
  schemas: { list: z.ZodType<TQuery>; create: z.ZodType<TCreate>; update: z.ZodType<TUpdate> };
}): Router {
  const { basePath, service, schemas } = options;
  const router = Router();
  const read = requirePermission(Permission.MASTER_DATA_READ);
  const manage = requirePermission(Permission.MASTER_DATA_MANAGE);

  const list: RequestHandler = async (req, res) => {
    const { query } = validated<{ query: TQuery }>(res);
    res.json(await service.list(requestContext(req, res), query));
  };

  const getOne: RequestHandler = async (req, res) => {
    const { params } = validated<{ params: { id: string } }>(res);
    res.json(await service.get(requestContext(req, res), params.id));
  };

  const create: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: TCreate }>(res);
    const created = await service.create(requestContext(req, res), body);
    res.status(201).location(`/api/v1${basePath}/${created.id}`).json(created);
  };

  const update: RequestHandler = async (req, res) => {
    const { params, body } = validated<{ params: { id: string }; body: TUpdate }>(res);
    res.json(await service.update(requestContext(req, res), params.id, body));
  };

  router.get('/', read, validate({ query: schemas.list }), list);
  router.get('/:id', read, validate({ params: IdParamsSchema }), getOne);
  router.post('/', manage, validate({ body: schemas.create }), create);
  router.patch('/:id', manage, validate({ params: IdParamsSchema, body: schemas.update }), update);
  return router;
}
