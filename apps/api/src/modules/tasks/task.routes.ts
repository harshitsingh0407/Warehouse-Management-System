import { Router, type RequestHandler } from 'express';
import {
  NextTaskSchema,
  Permission,
  TaskListQuerySchema,
  type NextTask,
  type TaskListQuery,
} from '@wms/shared';
import type { Db } from '../../db/client.js';
import { IdParamsSchema } from '../../lib/params.js';
import { requestContext } from '../../lib/request-context.js';
import { idempotency } from '../../middleware/idempotency.js';
import { requireAnyPermission } from '../../middleware/require-permission.js';
import { validate, validated } from '../../middleware/validate.js';
import type { TaskService } from './task.service.js';

/**
 * /api/v1/tasks — mounted behind `authenticate` in app.ts.
 *
 *   GET  /               inbound:read | outbound:read | counts:read      work list (default OPEN + IN_PROGRESS)
 *   GET  /:id            inbound:read | outbound:read | counts:read
 *   GET  /summary        inbound:receive | outbound:fulfil | counts:perform   work waiting per type + my task (Phase 8)
 *   POST /next           inbound:receive | outbound:fulfil | counts:perform   my next task (SKIP LOCKED queue)
 *   POST /:id/claim      (same as next)                                  OPEN → IN_PROGRESS (me)
 *   POST /:id/release    (same as next)                                  IN_PROGRESS → OPEN
 *   POST /:id/complete   (same as next)          posts the movement / records the count  [Idempotency-Key]
 *
 * The route lets in anyone who may do SOME task work; the service then checks the permission
 * for this task's type (PUTAWAY → inbound:receive, PICK → outbound:fulfil, COUNT →
 * counts:perform). The complete body depends on the type too (bin + reason for putaway, scanned
 * bin + item for a pick, scanned bin + found items for a count), so the service validates it
 * with the matching shared schema.
 *
 * Claim / release / next change no stock and are naturally repeatable, so they need no key.
 */
export function taskRoutes(service: TaskService, db: Db): Router {
  const router = Router();
  const read = requireAnyPermission(
    Permission.INBOUND_READ,
    Permission.OUTBOUND_READ,
    Permission.COUNTS_READ,
  );
  const work = requireAnyPermission(
    Permission.INBOUND_RECEIVE,
    Permission.OUTBOUND_FULFIL,
    Permission.COUNTS_PERFORM,
  );
  const byId = validate({ params: IdParamsSchema });
  type IdParams = { params: { id: string } };

  const list: RequestHandler = async (req, res) => {
    const { query } = validated<{ query: TaskListQuery }>(res);
    res.json(await service.list(requestContext(req, res), query));
  };
  const getOne: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.get(requestContext(req, res), params.id));
  };
  const next: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: NextTask }>(res);
    res.json(await service.next(requestContext(req, res), body));
  };
  const summary: RequestHandler = async (req, res) => {
    res.json(await service.summary(requestContext(req, res)));
  };
  const claim: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.claim(requestContext(req, res), params.id));
  };
  const release: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.release(requestContext(req, res), params.id));
  };
  const complete: RequestHandler = async (req, res) => {
    const { params } = validated<IdParams>(res);
    res.json(await service.complete(requestContext(req, res), params.id, req.body));
  };

  router.get('/', read, validate({ query: TaskListQuerySchema }), list);
  // Before '/:id', or Express would treat "summary" as a task id.
  router.get('/summary', work, summary);
  router.post('/next', work, validate({ body: NextTaskSchema }), next);
  router.get('/:id', read, byId, getOne);
  router.post('/:id/claim', work, byId, claim);
  router.post('/:id/release', work, byId, release);
  router.post('/:id/complete', work, byId, idempotency(db), complete);
  return router;
}
