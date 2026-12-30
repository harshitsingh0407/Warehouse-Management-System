import { Router, type RequestHandler } from 'express';
import {
  CreateOrderSchema,
  OrderListQuerySchema,
  Permission,
  ShipOrderSchema,
  UpdateOrderSchema,
  type CreateOrder,
  type OrderListQuery,
  type ShipOrder,
  type UpdateOrder,
} from '@wms/shared';
import type { Db } from '../../db/client.js';
import { IdParamsSchema, VersionBodySchema } from '../../lib/params.js';
import { requestContext } from '../../lib/request-context.js';
import { idempotency } from '../../middleware/idempotency.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { validate, validated } from '../../middleware/validate.js';
import type { OutboundService } from './outbound.service.js';

/**
 * /api/v1/orders — mounted behind `authenticate` in app.ts.
 *
 *   GET   /                   outbound:read     list (status, customer, q; keyset)
 *   GET   /:id                outbound:read     header + lines + allocations + picks + shipment
 *   GET   /:id/packing-slip   outbound:read     what goes in the box
 *   POST  /                   outbound:manage   create (OPEN)
 *   PATCH /:id                outbound:manage   edit while OPEN (body.version)
 *   POST  /:id/allocate       outbound:manage   reserve stock → (PARTIALLY_)ALLOCATED  [Idempotency-Key]
 *   POST  /:id/release        outbound:manage   → PICKING + pick tasks                [Idempotency-Key]
 *   POST  /:id/cancel         outbound:manage   → CANCELLED, reservations given back   [Idempotency-Key]
 *   POST  /:id/ship           outbound:fulfil   PICKED → SHIPPED (SHIP movement)       [Idempotency-Key]
 *
 * Unlike an ASN cancel, an order cancel changes reservations (stock numbers), so it is a
 * stock-changing command and takes an Idempotency-Key as well as the version.
 */
export function outboundRoutes(service: OutboundService, db: Db): Router {
  const router = Router();
  const onceOnly = idempotency(db);
  const read = requirePermission(Permission.OUTBOUND_READ);
  const manage = requirePermission(Permission.OUTBOUND_MANAGE);
  const fulfil = requirePermission(Permission.OUTBOUND_FULFIL);
  const byId = validate({ params: IdParamsSchema });

  type IdParams = { params: { id: string } };

  const list: RequestHandler = async (req, res) => {
    const { query } = validated<{ query: OrderListQuery }>(res);
    res.json(await service.list(requestContext(req, res), query));
  };
  const getOne: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.get(requestContext(req, res), params.id));
  };
  const packingSlip: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.packingSlip(requestContext(req, res), params.id));
  };
  const create: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: CreateOrder }>(res);
    const order = await service.create(requestContext(req, res), body);
    res.status(201).location(`/api/v1/orders/${order.id}`).json(order);
  };
  const update: RequestHandler = async (req, res) => {
    const { params, body } = validated<IdParams & { body: UpdateOrder }>(res);
    res.json(await service.update(requestContext(req, res), params.id, body));
  };
  const allocate: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.allocate(requestContext(req, res), params.id));
  };
  const release: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.release(requestContext(req, res), params.id));
  };
  const cancel: RequestHandler = async (req, res) => {
    const { params, body } = validated<IdParams & { body: { version: number } }>(res);
    res.json(await service.cancel(requestContext(req, res), params.id, body.version));
  };
  const ship: RequestHandler = async (req, res) => {
    const { params, body } = validated<IdParams & { body: ShipOrder }>(res);
    res.json(await service.ship(requestContext(req, res), params.id, body));
  };

  router.get('/', read, validate({ query: OrderListQuerySchema }), list);
  router.get('/:id', read, byId, getOne);
  router.get('/:id/packing-slip', read, byId, packingSlip);
  router.post('/', manage, validate({ body: CreateOrderSchema }), create);
  router.patch(
    '/:id',
    manage,
    validate({ params: IdParamsSchema, body: UpdateOrderSchema }),
    update,
  );
  router.post('/:id/allocate', manage, byId, onceOnly, allocate);
  router.post('/:id/release', manage, byId, onceOnly, release);
  router.post(
    '/:id/cancel',
    manage,
    validate({ params: IdParamsSchema, body: VersionBodySchema }),
    onceOnly,
    cancel,
  );
  router.post(
    '/:id/ship',
    fulfil,
    validate({ params: IdParamsSchema, body: ShipOrderSchema }),
    onceOnly,
    ship,
  );
  return router;
}
