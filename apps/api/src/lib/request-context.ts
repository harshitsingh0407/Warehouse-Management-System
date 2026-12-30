import type { Request, Response } from 'express';
import type { AuthContext } from '../middleware/authenticate.js';
import type { Logger } from './logger.js';

/**
 * Everything a service needs to know about the current request, WITHOUT Express types.
 * Controllers build it; services receive it. Services stay HTTP-agnostic, so the same
 * service could be called from a queue worker or a CLI script with a hand-made context.
 */
export interface RequestContext {
  requestId: string | undefined;
  ip: string | undefined;
  userAgent: string | undefined;
  /** Request-scoped logger: every line carries requestId (and userId/orgId once logged in). */
  log: Logger;
  /** Present on routes behind `authenticate`. */
  auth?: AuthContext;
  /**
   * Present on routes behind the `idempotency` middleware: the claimed Idempotency-Key. The
   * service stores its response under this key INSIDE its own transaction (lib/idempotency.ts),
   * so "stock posted" and "response remembered" commit together or not at all.
   */
  idempotencyKey?: string;
}

export function requestContext(req: Request, res: Response): RequestContext {
  const auth = res.locals.auth;
  const idempotencyKey: unknown = res.locals.idempotencyKey;
  return {
    requestId: typeof req.id === 'string' ? req.id : undefined,
    ip: req.ip,
    userAgent: req.get('user-agent')?.slice(0, 512),
    log: req.log,
    ...(auth ? { auth } : {}),
    ...(typeof idempotencyKey === 'string' ? { idempotencyKey } : {}),
  };
}
