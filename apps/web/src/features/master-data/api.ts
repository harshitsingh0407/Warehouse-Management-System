import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { z } from 'zod';
import {
  ImportReportSchema,
  ItemListResponseSchema,
  ItemSchema,
  LocationListResponseSchema,
  LocationSchema,
  PartnerListResponseSchema,
  PartnerSchema,
  WarehouseListResponseSchema,
  WarehouseSchema,
  type ImportResource,
} from '@wms/shared';
import { apiFetch } from '../../lib/api-client';

/**
 * Server state for master data, via TanStack Query.
 *
 * Data flow for a list page:
 *   component → useResourceList('items', { q, cursor }) → cache hit? render instantly
 *     → otherwise GET /api/v1/items?q=…&cursor=… → response validated by the SHARED schema
 *     → cached under ['master-data', 'items', 'list', params]
 * After a create/update/import, every 'master-data' query is invalidated, so all open lists
 * refetch and show the change. The cache is cleared on sign-out (AuthProvider).
 */
const RESOURCES = {
  warehouses: { list: WarehouseListResponseSchema, item: WarehouseSchema },
  locations: { list: LocationListResponseSchema, item: LocationSchema },
  items: { list: ItemListResponseSchema, item: ItemSchema },
  partners: { list: PartnerListResponseSchema, item: PartnerSchema },
} as const;

export type Resource = keyof typeof RESOURCES;
export type RecordOf<R extends Resource> = z.infer<(typeof RESOURCES)[R]['item']>;
export type ListParams = Record<string, string | number | boolean | undefined>;

export const masterDataKeys = {
  all: ['master-data'] as const,
  resource: (r: Resource) => [...masterDataKeys.all, r] as const,
  list: (r: Resource, params: ListParams) =>
    [...masterDataKeys.resource(r), 'list', params] as const,
};

export function toQueryString(params: ListParams): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export function fetchList<R extends Resource>(
  resource: R,
  params: ListParams,
  signal?: AbortSignal,
) {
  return apiFetch(`/${resource}${toQueryString(params)}`, {
    // TypeScript can't narrow RESOURCES[resource] for a generic R; the map guarantees the match.
    schema: RESOURCES[resource].list as unknown as z.ZodType<{
      data: RecordOf<R>[];
      page: { limit: number; nextCursor: string | null };
    }>,
    ...(signal ? { signal } : {}),
  });
}

export function useResourceList<R extends Resource>(
  resource: R,
  params: ListParams,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: masterDataKeys.list(resource, params),
    queryFn: ({ signal }) => fetchList(resource, params, signal),
    // Keep showing the current page while the next one loads (no flash of "Loading…").
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
  });
}

/** POST (create) or PATCH (update), then refresh everything master-data related. */
export function useSaveResource<R extends Resource>(resource: R) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: object }) =>
      apiFetch(id ? `/${resource}/${id}` : `/${resource}`, {
        method: id ? 'PATCH' : 'POST',
        body,
        schema: RESOURCES[resource].item as unknown as z.ZodType<RecordOf<R>>,
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: masterDataKeys.all }),
  });
}

/** POST /imports/:resource with the CSV text as the body. */
export function runImport(resource: ImportResource, csv: string, dryRun: boolean) {
  return apiFetch(`/imports/${resource}?dryRun=${dryRun}`, {
    method: 'POST',
    rawBody: { data: csv, contentType: 'text/csv' },
    schema: ImportReportSchema,
  });
}
