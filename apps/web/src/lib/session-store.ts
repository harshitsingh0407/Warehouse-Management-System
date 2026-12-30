import type { Session } from '@wms/shared';

/**
 * The browser's single source of truth for "who is signed in", OUTSIDE React.
 *
 * Why outside React? The API client (plain TypeScript, not a component) must read the access
 * token for every request and update it after a silent refresh. React components subscribe
 * to the same store with useSyncExternalStore (see features/auth/use-auth.ts), so both worlds
 * always agree.
 *
 * Security: the access token lives ONLY in this JS variable. It is never written to
 * localStorage/sessionStorage (readable by any injected script, and persisted to disk).
 * A page reload loses it on purpose; the httpOnly refresh cookie gets a new one.
 */
export type SessionState =
  | { status: 'loading' }
  | { status: 'anonymous'; reason?: 'signed-out' | 'expired' }
  | { status: 'authenticated'; session: Session; accessToken: string };

let state: SessionState = { status: 'loading' };
const listeners = new Set<() => void>();

export const sessionStore = {
  get: (): SessionState => state,
  set(next: SessionState): void {
    state = next;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function getAccessToken(): string | undefined {
  return state.status === 'authenticated' ? state.accessToken : undefined;
}
