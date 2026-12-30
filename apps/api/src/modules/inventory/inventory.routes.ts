import { Router, type RequestHandler } from 'express';
import {
  BalanceListQuerySchema,
  CreateAdjustmentSchema,
  CreateMoveSchema,
  LedgerListQuerySchema,
  Permission,
  type BalanceListQuery,
  type CreateAdjustment,
  type CreateMove,
  type LedgerListQuery,
} from '@wms/shared';
import type { Db } from '../../db/client.js';
import { requestContext } from '../../lib/request-context.js';
import { idempotency } from '../../middleware/idempotency.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { validate, validated } from '../../middleware/validate.js';
import type { InventoryService } from './inventory.service.js';

/**
 * /api/v1/inventory — mounted behind `authenticate` in app.ts.
 *
 *   GET  /balances      inventory:read       stock per bin × item (filters, keyset paging)
 *   GET  /transactions  inventory:read       the ledger, newest first
 *   POST /adjustments   inventory:adjust     +/− with a reason          (Idempotency-Key required)
 *   POST /moves         inventory:move       bin → bin                  (Idempotency-Key required)
 *   GET  /reconcile     inventory:reconcile  SUM(ledger) = balances?    (admin)
 *
 * Order on the POST routes: permission → validate → idempotency → handler. A forbidden or
 * invalid request never claims an idempotency key.
 */
export function inventoryRoutes(service: InventoryService, db: Db): Router {
  const router = Router();
  const onceOnly = idempotency(db);

  const listBalances: RequestHandler = async (req, res) => {
    const { query } = validated<{ query: BalanceListQuery }>(res);
    res.json(await service.listBalances(requestContext(req, res), query));
  };

  const listLedger: RequestHandler = async (req, res) => {
    const { query } = validated<{ query: LedgerListQuery }>(res);
    res.json(await service.listLedger(requestContext(req, res), query));
  };

  const adjust: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: CreateAdjustment }>(res);
    res.status(201).json(await service.adjust(requestContext(req, res), body));
  };

  const move: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: CreateMove }>(res);
    res.status(201).json(await service.move(requestContext(req, res), body));
  };

  const reconcile: RequestHandler = async (req, res) => {
    res.json(await service.reconcile(requestContext(req, res)));
  };

  const read = requirePermission(Permission.INVENTORY_READ);
  router.get('/balances', read, validate({ query: BalanceListQuerySchema }), listBalances);
  router.get('/transactions', read, validate({ query: LedgerListQuerySchema }), listLedger);
  router.post(
    '/adjustments',
    requirePermission(Permission.INVENTORY_ADJUST),
    validate({ body: CreateAdjustmentSchema }),
    onceOnly,
    adjust,
  );
  router.post(
    '/moves',
    requirePermission(Permission.INVENTORY_MOVE),
    validate({ body: CreateMoveSchema }),
    onceOnly,
    move,
  );
  router.get('/reconcile', requirePermission(Permission.INVENTORY_RECONCILE), reconcile);
  return router;
}
