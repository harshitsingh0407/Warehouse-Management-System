import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  IDEMPOTENCY_HEADER,
  OrderListResponseSchema,
  OrderSchema,
  PackingSlipSchema,
  type CreateOrder,
  type ShipOrder,
  type UpdateOrder,
} from '@wms/shared';
import { apiFetch } from '../../lib/api-client';
import { toQueryString, type ListParams } from '../master-data/api';

/**
 * Server state for outbound (TanStack Query).
 *
 *   Order list    → useOrders({ status, q, cursor })  → GET /orders
 *   Order detail  → useOrder(id)                      → GET /orders/:id
 *   Packing slip  → usePackingSlip(id)                → GET /orders/:id/packing-slip
 *   Commands      → useOrderCommand(id)               → POST /orders/:id/<allocate|release|…>
 *
 * Every command answers with the whole updated order, written straight into the detail cache.
 * Stock and task screens are invalidated too: allocating changes `allocated`, releasing creates
 * pick tasks, shipping removes stock.
 */
export const outboundKeys = {
  all: ['orders'] as const,
  list: (params: ListParams) => [...outboundKeys.all, 'list', params] as const,
  detail: (id: string) => [...outboundKeys.all, 'detail', id] as const,
  slip: (id: string) => [...outboundKeys.all, 'slip', id] as const,
};

export function useOrders(params: ListParams) {
  return useQuery({
    queryKey: outboundKeys.list(params),
    queryFn: ({ signal }) =>
      apiFetch(`/orders${toQueryString(params)}`, { schema: OrderListResponseSchema, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useOrder(id: string) {
  return useQuery({
    queryKey: outboundKeys.detail(id),
    queryFn: ({ signal }) => apiFetch(`/orders/${id}`, { schema: OrderSchema, signal }),
  });
}

export function usePackingSlip(id: string) {
  return useQuery({
    queryKey: outboundKeys.slip(id),
    queryFn: ({ signal }) =>
      apiFetch(`/orders/${id}/packing-slip`, { schema: PackingSlipSchema, signal }),
  });
}

/** Create (no id) or edit (id + version in the body) an order. Managers only. */
export function useSaveOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: CreateOrder | UpdateOrder }) =>
      apiFetch(id ? `/orders/${id}` : '/orders', {
        method: id ? 'PATCH' : 'POST',
        body,
        schema: OrderSchema,
      }),
    onSuccess: (order) => queryClient.setQueryData(outboundKeys.detail(order.id), order),
    onSettled: () => queryClient.invalidateQueries({ queryKey: outboundKeys.all }),
  });
}

export type OrderCommand =
  | { kind: 'allocate'; key: string }
  | { kind: 'release'; key: string }
  | { kind: 'cancel'; version: number; key: string }
  | { kind: 'ship'; body: ShipOrder; key: string };

function commandBody(command: OrderCommand): object {
  switch (command.kind) {
    case 'cancel':
      return { version: command.version };
    case 'ship':
      return command.body;
    default:
      return {};
  }
}

/**
 * POST one order command with its Idempotency-Key (one per user action, reused when the user
 * presses the button again after an error, so the server applies it once — ADR-0016).
 */
export function useOrderCommand(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (command: OrderCommand) =>
      apiFetch(`/orders/${id}/${command.kind}`, {
        method: 'POST',
        body: commandBody(command),
        headers: { [IDEMPOTENCY_HEADER]: command.key },
        schema: OrderSchema,
      }),
    onSuccess: (order) => queryClient.setQueryData(outboundKeys.detail(order.id), order),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: outboundKeys.all }),
        queryClient.invalidateQueries({ queryKey: ['inventory'] }),
        queryClient.invalidateQueries({ queryKey: ['tasks'] }),
      ]);
    },
  });
}
