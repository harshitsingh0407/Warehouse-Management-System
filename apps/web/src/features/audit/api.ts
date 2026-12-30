import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AuditListResponseSchema } from '@wms/shared';
import { apiFetch } from '../../lib/api-client';
import { toQueryString, type ListParams } from '../master-data/api';

export const auditKeys = {
  all: ['audit'] as const,
  list: (params: ListParams) => [...auditKeys.all, 'list', params] as const,
};

/**
 * GET /api/v1/audit (audit:read). The log changes with every action, so the API sends
 * Cache-Control: no-store, and here a short staleTime keeps it current while paging.
 */
export function useAuditLog(params: ListParams) {
  return useQuery({
    queryKey: auditKeys.list(params),
    queryFn: ({ signal }) =>
      apiFetch(`/audit${toQueryString(params)}`, { schema: AuditListResponseSchema, signal }),
    placeholderData: keepPreviousData,
    staleTime: 5_000,
  });
}
