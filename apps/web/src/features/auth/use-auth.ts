import { useCallback, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { AuthResponseSchema, type LoginRequest, type Permission } from '@wms/shared';
import { apiFetch } from '../../lib/api-client';
import { sessionStore } from '../../lib/session-store';

/** POST /auth/login → store the session. Throws ApiError (the form shows it). */
export async function signIn(credentials: LoginRequest): Promise<void> {
  const {
    accessToken,
    expiresIn: _expiresIn,
    ...session
  } = await apiFetch('/auth/login', {
    method: 'POST',
    body: credentials,
    schema: AuthResponseSchema,
    auth: false,
  });
  sessionStore.set({ status: 'authenticated', session, accessToken });
}

/** POST /auth/logout → forget the session locally even if the server call fails. */
export async function signOut(): Promise<void> {
  try {
    await apiFetch('/auth/logout', { method: 'POST', schema: z.unknown(), auth: false });
  } finally {
    sessionStore.set({ status: 'anonymous', reason: 'signed-out' });
  }
}

/**
 * React view of the session store. Re-renders the component whenever the session changes
 * (sign-in, silent refresh with a new role, expiry, sign-out).
 */
export function useAuth() {
  const state = useSyncExternalStore(sessionStore.subscribe, sessionStore.get);
  const session = state.status === 'authenticated' ? state.session : undefined;

  /** UI convenience only (hide buttons). The API enforces every permission itself. */
  const can = useCallback(
    (permission: Permission) => session?.permissions.includes(permission) ?? false,
    [session],
  );

  return { state, session, can, signIn, signOut };
}
