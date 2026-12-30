import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import type { ApiError } from './api-client';

/**
 * Online / offline as TanStack Query sees it (Phase 8, ADR-0025). Using the same source as the
 * query client matters: while this says offline, queries stop refetching and mutations wait
 * ("paused") instead of failing, and they continue by themselves when it says online again.
 */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (onChange) => onlineManager.subscribe(onChange),
    () => onlineManager.isOnline(),
    () => true,
  );
}

/**
 * What to tell an operator when a stock command failed. A network failure is the one case
 * where the person must know that trying again is SAFE: the screen kept the Idempotency-Key,
 * so a repeat either does the work once or replays the answer the server already stored.
 */
export function workErrorMessage(err: ApiError): string {
  if (err.code === 'NETWORK_ERROR') {
    return 'The connection dropped before the server answered. Press Confirm again: it is safe, nothing will be done twice.';
  }
  return err.detail ?? err.message;
}
