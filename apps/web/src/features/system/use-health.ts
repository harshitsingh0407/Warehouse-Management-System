import { useQuery } from '@tanstack/react-query';
import { HealthResponseSchema } from '@wms/shared';
import { apiFetch } from '../../lib/api-client';

/** Query keys are hierarchical arrays; invalidating ['system'] refreshes everything below it. */
export const systemKeys = {
  all: ['system'] as const,
  health: () => [...systemKeys.all, 'health'] as const,
};

/** Server state for the status page: fetched, cached and refreshed every 10 s by TanStack Query. */
export function useHealth() {
  return useQuery({
    queryKey: systemKeys.health(),
    queryFn: ({ signal }) => apiFetch('/health', { schema: HealthResponseSchema, signal }),
    refetchInterval: 10_000,
    staleTime: 0,
  });
}
