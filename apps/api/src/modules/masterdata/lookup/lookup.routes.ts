import { Router, type RequestHandler } from 'express';
import { LookupQuerySchema, Permission, type LookupQuery } from '@wms/shared';
import { requestContext } from '../../../lib/request-context.js';
import { requirePermission } from '../../../middleware/require-permission.js';
import { validate, validated } from '../../../middleware/validate.js';
import type { LookupService } from './lookup.service.js';

/**
 * GET /api/v1/lookup?code=LOC:A-01-02[&types=location,item][&mode=exact|prefix][&limit=10]
 * Always 200: "no match" is a normal answer (`matches: []`), not an error.
 */
export function lookupRoutes(service: LookupService): Router {
  const router = Router();
  const lookup: RequestHandler = async (req, res) => {
    const { query } = validated<{ query: LookupQuery }>(res);
    res.json(await service.lookup(requestContext(req, res), query));
  };
  router.get(
    '/',
    requirePermission(Permission.MASTER_DATA_READ),
    validate({ query: LookupQuerySchema }),
    lookup,
  );
  return router;
}
