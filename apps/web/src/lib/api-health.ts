import { useSyncExternalStore } from 'react';
import { API_BASE } from './api-client';

/**
 * "Can the browser reach the API?" (Phase 10). Different from online/offline (lib/network.ts):
 * the laptop can have Wi-Fi while the API is down, restarting, or a proxy in between fails.
 *
 * The query client flips this to false when a call fails with NETWORK_ERROR, and back to true on
 * any success. While false, a banner is shown and the API's health endpoint is checked every
 * few seconds, so the banner disappears by itself when the server is back.
 */
let reachable = true;
const listeners = new Set<() => void>();

function set(value: boolean): void {
  if (value === reachable) return;
  reachable = value;
  for (const l of listeners) l();
}

export const markApiReachable = () => set(true);
export const markApiUnreachable = () => set(false);
export const isApiReachable = () => reachable;

export function useApiReachable(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => reachable,
    () => true,
  );
}

/** One cheap check: does GET /api/v1/health answer at all? (Any HTTP answer from the API counts.) */
export async function probeApi(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/health`, { cache: 'no-store', credentials: 'omit' });
    // 502/504 come from the proxy (Vite, nginx, Netlify) when the API behind it is down.
    const ok = res.status !== 502 && res.status !== 504;
    if (ok) markApiReachable();
    return ok;
  } catch {
    return false;
  }
}
