import { withTx, type Db, type Tx } from '../db/client.js';
import { tenantOf } from './guards.js';
import { completeIdempotencyKey } from './idempotency.js';
import type { RequestContext } from './request-context.js';

/**
 * Run a command in ONE transaction that also stores the response under the request's
 * Idempotency-Key (when the route has the idempotency middleware). The change, its read-back
 * and the remembered response commit together — so a retry either replays a response that
 * really happened, or finds no trace of a request that rolled back (ADR-0016).
 *
 * `status` is the HTTP status the controller will send; the replay must send the same one.
 */
export function commandTx<T>(
  db: Db,
  ctx: RequestContext,
  status: number,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const { orgId } = tenantOf(ctx);
  return withTx(db, async (tx) => {
    const result = await fn(tx);
    if (ctx.idempotencyKey) {
      await completeIdempotencyKey(tx, orgId, ctx.idempotencyKey, status, result);
    }
    return result;
  });
}
