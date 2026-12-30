import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  BooleanQuerySchema,
  ErrorCode,
  IMPORT_COLUMNS,
  ImportResourceSchema,
  Permission,
  type ImportResource,
} from '@wms/shared';
import { AppError } from '../../../lib/errors.js';
import { requestContext } from '../../../lib/request-context.js';
import { requirePermission } from '../../../middleware/require-permission.js';
import { validate, validated } from '../../../middleware/validate.js';
import type { ImportService } from './import.service.js';

/**
 * /api/v1/imports
 *   GET  /:resource/template           a CSV with the header and one example row
 *   POST /:resource?dryRun=true|false  body = the CSV file (Content-Type: text/csv, ≤ 2 MB)
 *       200 ImportReport  dry run (with or without errors) or a clean commit
 *       400               the file itself is broken (header, format, too many rows)
 *       422 IMPORT_REJECTED  real run with row errors: nothing saved, `errors` lists them
 */
const ParamsSchema = z.object({ resource: ImportResourceSchema });
const QuerySchema = z.object({ dryRun: BooleanQuerySchema.default(false) });

/** Raw text body for CSV only; JSON routes keep their 1 MB JSON parser. */
const csvBody = express.text({
  type: ['text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel'],
  limit: '2mb',
});

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function importRoutes(service: ImportService): Router {
  const router = Router();
  const manage = requirePermission(Permission.MASTER_DATA_MANAGE);

  const template: RequestHandler = (_req, res) => {
    const { params } = validated<{ params: { resource: ImportResource } }>(res);
    const columns = IMPORT_COLUMNS[params.resource];
    const csv = [
      columns.map((c) => c.name).join(','),
      columns.map((c) => csvCell(c.example)).join(','),
    ].join('\r\n');
    res.type('text/csv').attachment(`${params.resource}-template.csv`).send(`${csv}\r\n`);
  };

  const run: RequestHandler = async (req, res) => {
    const { params, query } = validated<{
      params: { resource: ImportResource };
      query: { dryRun: boolean };
    }>(res);
    if (typeof req.body !== 'string') {
      throw new AppError(415, ErrorCode.UNSUPPORTED_MEDIA_TYPE, 'Unsupported media type', {
        detail: 'Send the file as the request body with Content-Type: text/csv.',
      });
    }
    res.json(
      await service.importCsv(requestContext(req, res), params.resource, req.body, query.dryRun),
    );
  };

  router.get('/:resource/template', manage, validate({ params: ParamsSchema }), template);
  router.post(
    '/:resource',
    manage,
    validate({ params: ParamsSchema, query: QuerySchema }),
    csvBody,
    run,
  );
  return router;
}
