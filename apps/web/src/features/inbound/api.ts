import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AsnListResponseSchema,
  AsnSchema,
  DiscrepancyReportSchema,
  IDEMPOTENCY_HEADER,
  type CheckIn,
  type CreateAsn,
  type Receive,
  type UpdateAsn,
} from '@wms/shared';
import { apiFetch } from '../../lib/api-client';
import { toQueryString, type ListParams } from '../master-data/api';

/**
 * Server state for inbound (TanStack Query).
 *
 *   ASN list    → useAsns({ status, q, cursor })  → GET /asns
 *   ASN detail  → useAsn(id)                      → GET /asns/:id
 *   Commands    → useAsnCommand()                 → POST /asns/:id/<check-in|receipts|…>
 *
 * Every command answers with the whole updated ASN, which is written straight into the
 * detail cache (no extra GET). Stock and task screens are invalidated because receiving and
 * completing change them too.
 */
export const inboundKeys = {
  all: ['asns'] as const,
  list: (params: ListParams) => [...inboundKeys.all, 'list', params] as const,
  detail: (id: string) => [...inboundKeys.all, 'detail', id] as const,
  discrepancies: (id: string) => [...inboundKeys.all, 'discrepancies', id] as const,
};

export function useAsns(params: ListParams) {
  return useQuery({
    queryKey: inboundKeys.list(params),
    queryFn: ({ signal }) =>
      apiFetch(`/asns${toQueryString(params)}`, { schema: AsnListResponseSchema, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useAsn(id: string) {
  return useQuery({
    queryKey: inboundKeys.detail(id),
    queryFn: ({ signal }) => apiFetch(`/asns/${id}`, { schema: AsnSchema, signal }),
  });
}

export function useDiscrepancies(id: string, enabled: boolean) {
  return useQuery({
    queryKey: inboundKeys.discrepancies(id),
    queryFn: ({ signal }) =>
      apiFetch(`/asns/${id}/discrepancies`, { schema: DiscrepancyReportSchema, signal }),
    enabled,
  });
}

/** Create (no id) or edit (id + version in the body) an ASN. Managers only. */
export function useSaveAsn() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: CreateAsn | UpdateAsn }) =>
      apiFetch(id ? `/asns/${id}` : '/asns', {
        method: id ? 'PATCH' : 'POST',
        body,
        schema: AsnSchema,
      }),
    onSuccess: (asn) => queryClient.setQueryData(inboundKeys.detail(asn.id), asn),
    onSettled: () => queryClient.invalidateQueries({ queryKey: inboundKeys.all }),
  });
}

export type AsnCommand =
  | { kind: 'check-in'; body: CheckIn; key: string }
  | { kind: 'receipts'; body: Receive; key: string }
  | { kind: 'void'; receiptLineId: string; key: string }
  | { kind: 'complete'; key: string }
  | { kind: 'cancel'; version: number };

function commandRequest(id: string, command: AsnCommand) {
  switch (command.kind) {
    case 'check-in':
    case 'receipts':
      return { path: `/asns/${id}/${command.kind}`, body: command.body, key: command.key };
    case 'void':
      return {
        path: `/asns/${id}/receipts/${command.receiptLineId}/void`,
        body: {},
        key: command.key,
      };
    case 'complete':
      return { path: `/asns/${id}/complete`, body: {}, key: command.key };
    case 'cancel':
      return { path: `/asns/${id}/cancel`, body: { version: command.version }, key: undefined };
  }
}

/**
 * POST one ASN command. `key` is the Idempotency-Key: one per user action, reused if the user
 * presses the button again after a network error, so the server applies it once (ADR-0016).
 */
export function useAsnCommand(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (command: AsnCommand) => {
      const req = commandRequest(id, command);
      return apiFetch(req.path, {
        method: 'POST',
        body: req.body,
        ...(req.key ? { headers: { [IDEMPOTENCY_HEADER]: req.key } } : {}),
        schema: AsnSchema,
      });
    },
    onSuccess: (asn) => queryClient.setQueryData(inboundKeys.detail(asn.id), asn),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: inboundKeys.all }),
        queryClient.invalidateQueries({ queryKey: ['inventory'] }),
        queryClient.invalidateQueries({ queryKey: ['tasks'] }),
      ]);
    },
  });
}

/** One Idempotency-Key per user action. */
export function newKey(): string {
  return crypto.randomUUID();
}
