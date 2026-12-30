import { sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { ListResponse } from '@wms/shared';
import { ValidationError } from './errors.js';

/**
 * Keyset ("cursor") pagination, ADR-0014.
 *
 * Every master-data list is sorted by (code, id). To get the next page we do NOT skip N rows
 * (OFFSET N reads and throws away N rows, so page 1,000 is 1,000× slower than page 1, and a row
 * inserted meanwhile shifts every later page). Instead we remember the last row we sent and ask
 * for rows AFTER it:
 *
 *   WHERE (code, id) > ('A-01-04', '0193…')  ORDER BY code, id  LIMIT 26
 *
 * The (org_id, code) index finds that starting point directly, so every page costs the same.
 * `id` breaks ties when codes repeat (location codes repeat across warehouses).
 *
 * The cursor sent to the client is opaque (base64url JSON): clients must not build or edit
 * it, which leaves us free to change the sort key later without breaking them.
 */
export interface Cursor {
  code: string;
  id: string;
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([cursor.code, cursor.id]), 'utf8').toString('base64url');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Decode a client-supplied cursor. Anything malformed is a 400, never a 500. */
export function decodeCursor(raw: string | undefined): Cursor | undefined {
  if (raw === undefined || raw === '') return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'string' &&
      UUID_RE.test(value[1])
    ) {
      return { code: value[0], id: value[1] };
    }
  } catch {
    // fall through to the validation error
  }
  throw new ValidationError([{ path: 'query.cursor', message: 'Invalid cursor' }]);
}

/** `(code, id) > (cursor.code, cursor.id)`: a row-value comparison PostgreSQL can answer from the index. */
export function afterCursor(
  codeColumn: AnyColumn,
  idColumn: AnyColumn,
  cursor: Cursor | undefined,
): SQL | undefined {
  if (!cursor) return undefined;
  return sql`(${codeColumn}, ${idColumn}) > (${cursor.code}, ${cursor.id}::uuid)`;
}

/**
 * Newest-first lists of documents (ASNs, tasks) sort by `id DESC` alone: ids are UUIDv7, which
 * start with a timestamp, so id order IS creation order and needs no tie-breaker. The cursor
 * is just the last id sent; the next page asks for `id < cursor`.
 */
export function encodeIdCursor(id: string): string {
  return Buffer.from(JSON.stringify([id]), 'utf8').toString('base64url');
}

export function decodeIdCursor(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (Array.isArray(value) && value.length === 1 && typeof value[0] === 'string') {
      if (UUID_RE.test(value[0])) return value[0];
    }
  } catch {
    // fall through to the validation error
  }
  throw new ValidationError([{ path: 'query.cursor', message: 'Invalid cursor' }]);
}

export function toIdPage<T extends { id: string }>(rows: T[], limit: number): ListResponse<T> {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data.at(-1);
  return { data, page: { limit, nextCursor: hasMore && last ? encodeIdCursor(last.id) : null } };
}

/**
 * Repositories fetch `limit + 1` rows. If the extra row came back, there IS a next page: drop
 * it and point the cursor at the last row we keep. One query, no COUNT(*) (which gets slow
 * on big tables and is rarely needed by a UI that only offers "Next").
 */
export function toPage<T>(rows: T[], limit: number, keyOf: (row: T) => Cursor): ListResponse<T> {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data.at(-1);
  return {
    data,
    page: { limit, nextCursor: hasMore && last ? encodeCursor(keyOf(last)) : null },
  };
}
