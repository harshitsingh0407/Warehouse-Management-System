import type { RequestHandler } from 'express';
import { ErrorCode } from '@wms/shared';
import { NotFoundError } from '../lib/errors.js';

/** Registered after all routes: any request that reached here matched nothing. */
export const notFound: RequestHandler = (req, _res, next) => {
  next(
    new NotFoundError(ErrorCode.ROUTE_NOT_FOUND, {
      detail: `No route for ${req.method} ${req.path}`,
    }),
  );
};
