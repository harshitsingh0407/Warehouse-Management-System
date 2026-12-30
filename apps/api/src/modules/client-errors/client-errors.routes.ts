import { Router, type RequestHandler } from 'express';
import { ClientErrorReportSchema, type ClientErrorReport } from '@wms/shared';
import { validate, validated } from '../../middleware/validate.js';
import type { TokenService } from '../auth/tokens.js';

/**
 * /api/v1/client-errors — browser error reports into the API logs (Phase 10, ADR-0029).
 *
 *   POST /   public, rate-limited per IP, body size-capped by the shared schema → 204
 *
 * Why public: a crash can happen before sign-in (login page) or exactly because the session
 * expired. If a valid access token is sent, the log line also says who and which tenant, which
 * makes "the client says it broke at 10:42" findable in seconds.
 *
 * The report is LOGGED (warn, `clientError` field), not stored in the database: logs are where
 * operators already look, they have retention, and a flood can't grow a table. Phase 11 can
 * forward the same events to an error tracker (Sentry-like) without changing the browser code.
 */
export function clientErrorRoutes(deps: {
  tokens: TokenService;
  rateLimit: RequestHandler;
}): Router {
  const router = Router();

  const report: RequestHandler = async (req, res) => {
    const { body } = validated<{ body: ClientErrorReport }>(res);
    let who: { userId: string; orgId: string } | undefined;
    const token = /^Bearer ([^\s]+)$/i.exec(req.get('authorization') ?? '')?.[1];
    if (token) {
      // Best effort only: an expired or forged token just means "anonymous report".
      who = await deps.tokens.verifyAccessToken(token).then(
        (c) => ({ userId: c.userId, orgId: c.orgId }),
        () => undefined,
      );
    }
    req.log.warn(
      {
        clientError: body,
        ...who,
        userAgent: req.get('user-agent')?.slice(0, 300),
      },
      `client error: ${body.kind}`,
    );
    res.status(204).end();
  };

  router.post('/', deps.rateLimit, validate({ body: ClientErrorReportSchema }), report);
  return router;
}
