import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  AsnListQuerySchema,
  CheckInSchema,
  CreateAsnSchema,
  Permission,
  ReceiveSchema,
  UpdateAsnSchema,
  type AsnListQuery,
  type CheckIn,
  type CreateAsn,
  type Receive,
  type UpdateAsn,
} from '@wms/shared';
import type { Db } from '../../db/client.js';
import { IdParamsSchema, VersionBodySchema } from '../../lib/params.js';
import { requestContext } from '../../lib/request-context.js';
import { idempotency } from '../../middleware/idempotency.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { validate, validated } from '../../middleware/validate.js';
import type { InboundService } from './inbound.service.js';

const ReceiptParamsSchema = z.object({
  id: z.uuid('Invalid id'),
  receiptLineId: z.uuid('Invalid id'),
});

/**
 * /api/v1/asns — mounted behind `authenticate` in app.ts.
 *
 *   GET   /                              inbound:read     list (status, supplier, q; keyset)
 *   GET   /:id                           inbound:read     header + lines + receipts + task progress
 *   GET   /:id/discrepancies             inbound:read     expected vs good vs damaged
 *   POST  /                              inbound:manage   create (OPEN)
 *   PATCH /:id                           inbound:manage   edit while OPEN (body.version)
 *   POST  /:id/cancel                    inbound:manage   OPEN → CANCELLED (body.version)
 *   POST  /:id/check-in                  inbound:receive  OPEN → ARRIVED            [Idempotency-Key]
 *   POST  /:id/receipts                  inbound:receive  post a RECEIPT            [Idempotency-Key]
 *   POST  /:id/receipts/:lineId/void     inbound:receive  reverse a receipt line    [Idempotency-Key]
 *   POST  /:id/complete                  inbound:receive  → RECEIVED + putaway tasks [Idempotency-Key]
 *
 * Create/edit/cancel are protected by the unique ASN number and the version check instead of
 * an Idempotency-Key: repeating them is harmless (duplicate → 409, stale → 409).
 */
export function inboundRoutes(service: InboundService, db: Db): Router {
  const router = Router();
  const onceOnly = idempotency(db);
  const read = requirePermission(Permission.INBOUND_READ);
  const manage = requirePermission(Permission.INBOUND_MANAGE);
  const receive = requirePermission(Permission.INBOUND_RECEIVE);
  const byId = validate({ params: IdParamsSchema });

  type IdParams = { params: { id: string } };

  const list: RequestHandler = async (req, res) => {
    const { query } = validated<{ query: AsnListQuery }>(res);
    res.json(await service.list(requestContext(req, res), query));
  };
  const getOne: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.get(requestContext(req, res), params.id));
  };
  const discrepancies: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.discrepancies(requestContext(req, res), params.id));
  };
  const create: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: CreateAsn }>(res);
    const asn = await service.create(requestContext(req, res), body);
    res.status(201).location(`/api/v1/asns/${asn.id}`).json(asn);
  };
  const update: RequestHandler = async (req, res) => {
    const { params, body } = validated<IdParams & { body: UpdateAsn }>(res);
    res.json(await service.update(requestContext(req, res), params.id, body));
  };
  const cancel: RequestHandler = async (req, res) => {
    const { params, body } = validated<IdParams & { body: { version: number } }>(res);
    res.json(await service.cancel(requestContext(req, res), params.id, body.version));
  };
  const checkIn: RequestHandler = async (req, res) => {
    const { params, body } = validated<IdParams & { body: CheckIn }>(res);
    res.json(await service.checkIn(requestContext(req, res), params.id, body));
  };
  const receiveGoods: RequestHandler = async (req, res) => {
    const { params, body } = validated<IdParams & { body: Receive }>(res);
    res.status(201).json(await service.receive(requestContext(req, res), params.id, body));
  };
  const voidReceipt: RequestHandler = async (req, res) => {
    const { params } = validated<{ params: { id: string; receiptLineId: string } }>(res);
    res.json(await service.voidReceipt(requestContext(req, res), params.id, params.receiptLineId));
  };
  const complete: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.complete(requestContext(req, res), params.id));
  };

  router.get('/', read, validate({ query: AsnListQuerySchema }), list);
  router.get('/:id', read, byId, getOne);
  router.get('/:id/discrepancies', read, byId, discrepancies);
  router.post('/', manage, validate({ body: CreateAsnSchema }), create);
  router.patch('/:id', manage, validate({ params: IdParamsSchema, body: UpdateAsnSchema }), update);
  router.post(
    '/:id/cancel',
    manage,
    validate({ params: IdParamsSchema, body: VersionBodySchema }),
    cancel,
  );
  router.post(
    '/:id/check-in',
    receive,
    validate({ params: IdParamsSchema, body: CheckInSchema }),
    onceOnly,
    checkIn,
  );
  router.post(
    '/:id/receipts',
    receive,
    validate({ params: IdParamsSchema, body: ReceiveSchema }),
    onceOnly,
    receiveGoods,
  );
  router.post(
    '/:id/receipts/:receiptLineId/void',
    receive,
    validate({ params: ReceiptParamsSchema }),
    onceOnly,
    voidReceipt,
  );
  router.post('/:id/complete', receive, byId, onceOnly, complete);
  return router;
}
