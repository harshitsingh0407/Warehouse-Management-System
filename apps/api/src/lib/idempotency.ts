import { and, eq, lt, sql } from 'drizzle-orm';
import { ErrorCode } from '@wms/shared';
import type { DbExecutor } from '../db/client.js';
import { idempotencyKeys } from '../db/schema/index.js';
import { ConflictError } from './errors.js';

/**
 * Idempotency-key store (ADR-0016), on the `idempotency_keys` table from Phase 2.
 *
 * Life of a key:
 *   1. CLAIM    — the middleware inserts (org, key, request hash, status 'in_progress') in its
 *                 own small autocommit statement. Only one request can win the INSERT.
 *   2. COMPLETE — the service, INSIDE its business transaction, flips the row to 'completed'
 *                 and stores the response. Stock change + stored response commit atomically:
 *                 there is no moment where stock moved but a retry would post it again.
 *   3. REPLAY   — a later request with the same key and same body gets the stored response.
 *   4. RELEASE  — if the request fails (4xx/5xx), nothing was committed, so the claim is
 *                 deleted and the client may retry with the same key.
 *
 * If the process dies between 1 and 2, the transaction rolled back and the row is left
 * 'in_progress'. After STALE_AFTER_MS it may be re-claimed (no transaction lives that long:
 * statement_timeout and the pool's limits end it first).
 */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const STALE_AFTER_MS = 2 * 60 * 1000;

export interface ClaimInput {
  orgId: string;
  key: string;
  userId: string;
  method: string;
  path: string;
  requestHash: string;
}

export type ClaimOutcome =
  | { kind: 'claimed' }
  | { kind: 'replay'; status: number; body: unknown }
  | { kind: 'mismatch' }
  | { kind: 'in_progress' };

const byKey = (orgId: string, key: string) =>
  and(eq(idempotencyKeys.orgId, orgId), eq(idempotencyKeys.key, key));

export async function claimIdempotencyKey(
  exec: DbExecutor,
  input: ClaimInput,
): Promise<ClaimOutcome> {
  const { orgId, key } = input;
  // An expired key is forgotten: the same value may start a new request.
  await exec
    .delete(idempotencyKeys)
    .where(and(byKey(orgId, key), lt(idempotencyKeys.expiresAt, sql`now()`)));

  // Bounded retry: between our failed INSERT and the SELECT, the other request may release
  // (delete) its claim; then we simply try to claim again.
  for (let attempt = 0; attempt < 3; attempt++) {
    const inserted = await exec
      .insert(idempotencyKeys)
      .values({
        ...input,
        status: 'in_progress',
        expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
      })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (inserted.length > 0) return { kind: 'claimed' };

    const [row] = await exec.select().from(idempotencyKeys).where(byKey(orgId, key));
    if (!row) continue;
    if (row.requestHash !== input.requestHash) return { kind: 'mismatch' };
    if (row.status === 'completed') {
      return { kind: 'replay', status: row.responseStatus ?? 200, body: row.responseBody };
    }
    const reclaimed = await exec
      .update(idempotencyKeys)
      .set({ createdAt: sql`now()`, userId: input.userId })
      .where(
        and(
          byKey(orgId, key),
          eq(idempotencyKeys.status, 'in_progress'),
          lt(
            idempotencyKeys.createdAt,
            sql`now() - make_interval(secs => ${STALE_AFTER_MS / 1000})`,
          ),
        ),
      )
      .returning({ key: idempotencyKeys.key });
    return reclaimed.length > 0 ? { kind: 'claimed' } : { kind: 'in_progress' };
  }
  return { kind: 'in_progress' };
}

/**
 * Call inside the business transaction, just before it commits. If our claim is gone (it was
 * judged stale and re-claimed by a retry), throw: rolling back is the only safe choice.
 */
export async function completeIdempotencyKey(
  exec: DbExecutor,
  orgId: string,
  key: string,
  responseStatus: number,
  responseBody: unknown,
): Promise<void> {
  const updated = await exec
    .update(idempotencyKeys)
    .set({ status: 'completed', responseStatus, responseBody })
    .where(and(byKey(orgId, key), eq(idempotencyKeys.status, 'in_progress')))
    .returning({ key: idempotencyKeys.key });
  if (updated.length === 0) {
    throw new ConflictError(ErrorCode.IDEMPOTENCY_IN_PROGRESS, {
      detail: 'This request was retried while still running. Check the result before trying again.',
    });
  }
}

/** The request failed: nothing was committed, so let the client retry with the same key. */
export async function releaseIdempotencyKey(
  exec: DbExecutor,
  orgId: string,
  key: string,
): Promise<void> {
  await exec
    .delete(idempotencyKeys)
    .where(and(byKey(orgId, key), eq(idempotencyKeys.status, 'in_progress')));
}
