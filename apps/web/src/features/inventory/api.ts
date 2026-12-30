import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BalanceListResponseSchema,
  IDEMPOTENCY_HEADER,
  LedgerListResponseSchema,
  MovementResultSchema,
  type CreateAdjustment,
  type CreateMove,
} from '@wms/shared';
import { apiFetch } from '../../lib/api-client';
import { toQueryString, type ListParams } from '../master-data/api';

/**
 * Server state for inventory (TanStack Query).
 *
 *   Stock screen  → useBalances({ q, locationId, … })  → GET /inventory/balances
 *   Ledger screen → useLedger({ itemId, type, … })     → GET /inventory/transactions
 *   Adjust / Move → useStockCommand('moves')           → POST with an Idempotency-Key
 *
 * After any stock change every ['inventory'] query is invalidated: the stock list, the ledger
 * and the scan page's "stock here" panel all refetch and show the new numbers.
 */
export const inventoryKeys = {
  all: ['inventory'] as const,
  balances: (params: ListParams) => [...inventoryKeys.all, 'balances', params] as const,
  ledger: (params: ListParams) => [...inventoryKeys.all, 'ledger', params] as const,
};

export function useBalances(params: ListParams, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: inventoryKeys.balances(params),
    queryFn: ({ signal }) =>
      apiFetch(`/inventory/balances${toQueryString(params)}`, {
        schema: BalanceListResponseSchema,
        signal,
      }),
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
  });
}

export function useLedger(params: ListParams) {
  return useQuery({
    queryKey: inventoryKeys.ledger(params),
    queryFn: ({ signal }) =>
      apiFetch(`/inventory/transactions${toQueryString(params)}`, {
        schema: LedgerListResponseSchema,
        signal,
      }),
    placeholderData: keepPreviousData,
  });
}

type Command =
  | { kind: 'adjustments'; body: CreateAdjustment; key: string }
  | { kind: 'moves'; body: CreateMove; key: string };

/**
 * POST a stock change. `key` is the Idempotency-Key: ONE per user action, made when the dialog
 * opens and reused if the user presses Confirm again after a network error. The server then
 * posts the stock once, however many times the request arrives (ADR-0016).
 */
export function useStockCommand() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (command: Command) =>
      apiFetch(`/inventory/${command.kind}`, {
        method: 'POST',
        body: command.body,
        headers: { [IDEMPOTENCY_HEADER]: command.key },
        schema: MovementResultSchema,
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: inventoryKeys.all }),
  });
}
