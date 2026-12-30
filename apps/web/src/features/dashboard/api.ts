import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { DashboardSchema } from '@wms/shared';
import { apiFetch } from '../../lib/api-client';
import { toQueryString } from '../master-data/api';

/**
 * Server state for the dashboard (Phase 9).
 *
 *   GET /dashboard?warehouseId=…   one response for the whole screen
 *
 * Freshness without push (ADR-0026): TanStack Query re-asks every 30 s while the page is open
 * and again when the tab regains focus. Finishing a task also invalidates ['dashboard']
 * (tasks/api.ts), so work done in this browser shows at once. `keepPreviousData` keeps the old
 * numbers on screen while the next answer loads: no flash of "Loading…" every 30 s.
 */
export const dashboardKeys = {
  all: ['dashboard'] as const,
  summary: (warehouseId: string) => [...dashboardKeys.all, warehouseId] as const,
};

export const DASHBOARD_REFRESH_MS = 30_000;

export function useDashboard(warehouseId: string) {
  return useQuery({
    queryKey: dashboardKeys.summary(warehouseId),
    queryFn: ({ signal }) =>
      apiFetch(`/dashboard${toQueryString({ warehouseId: warehouseId || undefined })}`, {
        schema: DashboardSchema,
        signal,
      }),
    refetchInterval: DASHBOARD_REFRESH_MS,
    placeholderData: keepPreviousData,
  });
}
