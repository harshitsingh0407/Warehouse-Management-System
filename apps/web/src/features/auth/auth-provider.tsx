import { useQueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { refreshAccessToken } from '../../lib/api-client';
import { sessionStore } from '../../lib/session-store';

/**
 * Session lifecycle, mounted once around the router:
 *
 * 1. Bootstrap — on page load the access token is gone (memory only), but the httpOnly refresh
 *    cookie may still be valid. Ask POST /auth/refresh once: success → signed in without
 *    typing a password; 401 → anonymous (login page). StrictMode's double mount is harmless:
 *    refreshAccessToken() is single-flight.
 * 2. Clean-up — whenever the session ends (sign-out, expiry, reuse detected), drop all cached
 *    server data so the next user on this computer never sees the previous user's data.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (sessionStore.get().status !== 'loading') return;
    refreshAccessToken().catch(() => {
      // 401 already set "anonymous". Network error (API down): treat as signed out too, so
      // the app doesn't hang on a spinner; signing in will surface the real problem.
      if (sessionStore.get().status === 'loading') sessionStore.set({ status: 'anonymous' });
    });
  }, []);

  useEffect(
    () =>
      sessionStore.subscribe(() => {
        if (sessionStore.get().status === 'anonymous') queryClient.clear();
      }),
    [queryClient],
  );

  return children;
}
