import type { IncomingMessage, ServerResponse } from 'node:http';
import { pinoHttp } from 'pino-http';
import { newId } from '../lib/ids.js';
import type { Logger } from '../lib/logger.js';

export const REQUEST_ID_HEADER = 'x-request-id';
/** Accept a caller-supplied request id only if it looks safe (no log injection). */
const SAFE_REQUEST_ID = /^[\w\-.:]{8,128}$/;

function fullUrl(req: IncomingMessage): string | undefined {
  return (req as IncomingMessage & { originalUrl?: string }).originalUrl ?? req.url;
}

/**
 * Request id + request logging, as the first middleware in the chain.
 *
 * 1. Request id: reuse the caller's X-Request-Id (e.g. from a proxy) if it is safe,
 *    otherwise generate a UUIDv7. It is echoed in the response header, attached to every
 *    log line of this request (`req.log`), and returned in error bodies, so a user's
 *    screenshot of an error leads straight to the matching log lines.
 * 2. Access log: one line per completed request with method, url, status and duration.
 *    5xx → error, 4xx → warn, others → info. Health probes are not logged (noise).
 */
export function httpLogger(logger: Logger) {
  return pinoHttp({
    logger,
    genReqId(req: IncomingMessage, res: ServerResponse) {
      const incoming = req.headers[REQUEST_ID_HEADER];
      const id =
        typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : newId();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    customAttributeKeys: { reqId: 'requestId' },
    // quietReqLogger: req.log is a child logger bound to { requestId }, so EVERY line logged
    // during the request (services, errors, the access line) carries the id at top level.
    quietReqLogger: true,
    // Evaluated when the response finishes, so the access line also says WHO made the
    // request and in WHICH tenant (set by authenticate) — essential for multi-tenant support.
    customProps(_req, res) {
      const auth = (
        res as ServerResponse & { locals?: { auth?: { userId: string; orgId: string } } }
      ).locals?.auth;
      return auth ? { userId: auth.userId, orgId: auth.orgId } : {};
    },
    autoLogging: {
      ignore: (req) => req.url?.startsWith('/health/') ?? false,
    },
    customLogLevel(_req, res, err) {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    // originalUrl: inside mounted routers Express rewrites req.url (e.g. "/health").
    customSuccessMessage: (req, res) => `${req.method} ${fullUrl(req)} ${res.statusCode}`,
    customErrorMessage: (req, res) => `${req.method} ${fullUrl(req)} ${res.statusCode}`,
    // Keep access logs small: no headers/bodies (they may hold tokens or personal data).
    serializers: {
      req: (req: { method: string; url: string }) => ({ method: req.method, url: req.url }),
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
  });
}
