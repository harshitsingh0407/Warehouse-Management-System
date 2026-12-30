import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { ApiError } from '../lib/api-client';
import { markApiReachable, markApiUnreachable } from '../lib/api-health';
import { reportApiError, shouldReportApiError } from '../lib/error-reporting';

/** Transient server answers (Phase 10): the server says "busy, try again shortly". */
const TRANSIENT_CODES = new Set(['DATABASE_TIMEOUT', 'TRANSIENT_CONFLICT', 'SERVICE_UNAVAILABLE']);

/**
 * Every failed query or mutation passes through here once, whichever screen started it:
 *   - NETWORK_ERROR → the "can't reach the server" banner (lib/api-health);
 *   - unexpected failures (5xx, broken contract) → reported to the API logs with their
 *     requestId (lib/error-reporting), so we hear about problems users don't report.
 * Screens still show their own message; this is the cross-cutting part.
 */
function onApiError(error: unknown): void {
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR') markApiUnreachable();
  if (shouldReportApiError(error) && !TRANSIENT_CODES.has(error.code)) reportApiError(error);
}

/**
 * TanStack Query owns all *server state* (data that lives in the API): caching, background
 * refetching, retries and de-duplication of identical requests.
 */
export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: onApiError, onSuccess: markApiReachable }),
  mutationCache: new MutationCache({ onError: onApiError, onSuccess: markApiReachable }),
  defaultOptions: {
    queries: {
      staleTime: 30_000, // data is "fresh" for 30 s: no refetch when revisiting a screen
      retry(failureCount, error) {
        // 4xx means the request itself is wrong (or forbidden): retrying won't help.
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
        return failureCount < 2;
      },
      // A 503 says how long to wait (Retry-After); otherwise back off 1 s, 2 s, 4 s… (max 10 s).
      retryDelay(failureCount, error) {
        if (error instanceof ApiError && TRANSIENT_CODES.has(error.code)) {
          return Math.min(10_000, (error.retryAfterSeconds ?? 2) * 1000);
        }
        return Math.min(10_000, 1000 * 2 ** failureCount);
      },
    },
    mutations: {
      retry: false, // never auto-retry writes (Idempotency-Key handles safe retries, Phase 4+)
    },
  },
});
