import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CountListResponseSchema,
  CountSchema,
  IDEMPOTENCY_HEADER,
  type CreateCount,
} from '@wms/shared';
import { apiFetch } from '../../lib/api-client';
import { toQueryString, type ListParams } from '../master-data/api';

/**
 * Server state for cycle counts (TanStack Query).
 *
 *   Count list    → useCounts({ status, q, cursor })  → GET /counts
 *   Count detail  → useCount(id)                      → GET /counts/:id
 *   Create        → useCreateCount()                  → POST /counts
 *   Commands      → useCountCommand(id)               → POST /counts/:id/<recount|approve|cancel>
 *
 * The detail answer depends on who asks: with counts:approve it carries expected quantities and
 * variances, without it those fields are null (blind count). The screen never has to hide
 * numbers it received; it simply never receives them.
 */
export const countKeys = {
  all: ['counts'] as const,
  list: (params: ListParams) => [...countKeys.all, 'list', params] as const,
  detail: (id: string) => [...countKeys.all, 'detail', id] as const,
};

export function useCounts(params: ListParams) {
  return useQuery({
    queryKey: countKeys.list(params),
    queryFn: ({ signal }) =>
      apiFetch(`/counts${toQueryString(params)}`, { schema: CountListResponseSchema, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useCount(id: string) {
  return useQuery({
    queryKey: countKeys.detail(id),
    queryFn: ({ signal }) => apiFetch(`/counts/${id}`, { schema: CountSchema, signal }),
  });
}

export function useCreateCount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateCount) =>
      apiFetch('/counts', { method: 'POST', body, schema: CountSchema }),
    onSuccess: (count) => queryClient.setQueryData(countKeys.detail(count.id), count),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: countKeys.all }),
        queryClient.invalidateQueries({ queryKey: ['tasks'] }),
      ]);
    },
  });
}

export type CountCommand =
  | { kind: 'recount'; version: number; locationIds: string[]; key: string }
  | { kind: 'approve'; version: number; key: string }
  | { kind: 'cancel'; version: number; key: string };

/** POST one count command with its Idempotency-Key (ADR-0016). Approving moves stock. */
export function useCountCommand(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (command: CountCommand) =>
      apiFetch(`/counts/${id}/${command.kind}`, {
        method: 'POST',
        body:
          command.kind === 'recount'
            ? { version: command.version, locationIds: command.locationIds }
            : { version: command.version },
        headers: { [IDEMPOTENCY_HEADER]: command.key },
        schema: CountSchema,
      }),
    onSuccess: (count) => queryClient.setQueryData(countKeys.detail(count.id), count),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: countKeys.all }),
        queryClient.invalidateQueries({ queryKey: ['inventory'] }),
        queryClient.invalidateQueries({ queryKey: ['tasks'] }),
      ]);
    },
  });
}
