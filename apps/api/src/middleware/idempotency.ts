import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import { ErrorCode, IDEMPOTENCY_HEADER, IdempotencyKeySchema } from '@wms/shared';
import type { Db } from '../db/client.js';
import { AppError, BusinessRuleError, ConflictError } from '../lib/errors.js';
import { claimIdempotencyKey, releaseIdempotencyKey } from '../lib/idempotency.js';
import { getAuth } from './authenticate.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      /** Set by `idempotency` once this request owns its key. */
      idempotencyKey?: string;
    }
  }
}

/**
 * Exactly-once stock changes over an unreliable network (ADR-0016).
 *
 * The operator taps "Confirm"; Wi-Fi drops before the response arrives; the app retries. Without
 * this, the retry posts the stock a second time. With it:
 *
 *   POST /inventory/moves   Idempotency-Key: 6f1c…   → claimed → service runs → 201 (stored)
 *   POST /inventory/moves   Idempotency-Key: 6f1c…   → same body → stored 201 replayed,
 *                                                      header Idempotent-Replayed: true
 *   same key, other body                             → 422 IDEMPOTENCY_KEY_REUSED
 *   same key while the first is still running        → 409 IDEMPOTENCY_IN_PROGRESS
 *   no key                                           → 400 IDEMPOTENCY_KEY_REQUIRED
 *
 * Mount after authenticate, requirePermission and validate: a request that is not allowed or
 * not valid never claims a key. The service completes the key inside its transaction
 * (RequestContext.idempotencyKey).
 */
export function idempotency(db: Db): RequestHandler {
  return async (req, res, next) => {
    const auth = getAuth(res);
    const raw = req.get(IDEMPOTENCY_HEADER);
    if (raw === undefined || raw.trim() === '') {
      throw new AppError(400, ErrorCode.IDEMPOTENCY_KEY_REQUIRED, 'Idempotency key required', {
        detail: `Send an ${IDEMPOTENCY_HEADER} header (e.g. a new UUID per user action) with every stock or workflow change.`,
        errors: [{ path: 'header.idempotency-key', message: 'Required' }],
      });
    }
    const parsed = IdempotencyKeySchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError(400, ErrorCode.IDEMPOTENCY_KEY_REQUIRED, 'Idempotency key invalid', {
        detail: `The ${IDEMPOTENCY_HEADER} header is not a valid key.`,
        errors: [
          { path: 'header.idempotency-key', message: parsed.error.issues[0]?.message ?? 'Invalid' },
        ],
      });
    }
    const key = parsed.data;
    const path = `${req.baseUrl}${req.path}`;
    // Fingerprint of WHO is asking WHAT. Same key + different fingerprint = client bug, or
    // another user replaying a leaked key: they get 422, never the first user's stored response
    // (Phase 10 security review).
    const requestHash = createHash('sha256')
      .update(`${auth.userId} ${req.method} ${path}\n${JSON.stringify(req.body ?? null)}`)
      .digest('hex');

    const outcome = await claimIdempotencyKey(db, {
      orgId: auth.orgId,
      key,
      userId: auth.userId,
      method: req.method,
      path,
      requestHash,
    });

    switch (outcome.kind) {
      case 'replay':
        req.log.info({ idempotencyKey: key }, 'idempotent replay');
        res.status(outcome.status).set('Idempotent-Replayed', 'true').json(outcome.body);
        return;
      case 'mismatch':
        throw new BusinessRuleError(ErrorCode.IDEMPOTENCY_KEY_REUSED, {
          detail:
            'This Idempotency-Key was already used for a different request. Use a new key per action.',
        });
      case 'in_progress':
        throw new ConflictError(ErrorCode.IDEMPOTENCY_IN_PROGRESS, {
          detail: 'The same request is still being processed. Wait a moment, then reload.',
          headers: { 'Retry-After': '2' },
        });
      case 'claimed':
        break;
    }

    res.locals.idempotencyKey = key;
    // Failed request → its transaction rolled back → free the key so a retry can run.
    res.on('finish', () => {
      if (res.statusCode < 400) return;
      releaseIdempotencyKey(db, auth.orgId, key).catch((err: unknown) => {
        req.log.error({ err, idempotencyKey: key }, 'failed to release idempotency key');
      });
    });
    next();
  };
}
