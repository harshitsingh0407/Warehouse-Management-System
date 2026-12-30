import { LookupResponseSchema, type LookupType } from '@wms/shared';
import { apiFetch } from '../../lib/api-client';

/**
 * GET /api/v1/lookup — resolve whatever was scanned or typed.
 *   mode "exact"  → on Enter / scanner input: the record(s) this code identifies
 *   mode "prefix" → while typing: suggestions starting with the text
 */
export function lookupCode(
  code: string,
  options: {
    mode?: 'exact' | 'prefix';
    types?: readonly LookupType[];
    limit?: number;
    signal?: AbortSignal;
  } = {},
) {
  const params = new URLSearchParams({ code, mode: options.mode ?? 'exact' });
  if (options.types?.length) params.set('types', options.types.join(','));
  if (options.limit) params.set('limit', String(options.limit));
  return apiFetch(`/lookup?${params.toString()}`, {
    schema: LookupResponseSchema,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/** Where each record type is managed in the UI, for "open" links from a scan result. */
export const LIST_PATH: Record<LookupType, string> = {
  item: '/master-data/items',
  location: '/master-data/locations',
  warehouse: '/master-data/warehouses',
  partner: '/master-data/partners',
};
