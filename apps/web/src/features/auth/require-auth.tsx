import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import type { Permission } from '@wms/shared';
import { CHANGE_PASSWORD_PATH } from './return-to';
import { useAuth } from './use-auth';

export function FullPageSpinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="py-24 text-center text-sm text-slate-500">
      {label}
    </div>
  );
}

/**
 * Layout route guard: renders the child routes only for a signed-in user. Otherwise it
 * redirects to /login and remembers where the user wanted to go (?returnTo=…).
 * This is UX, not security: the API rejects unauthenticated calls regardless.
 */
export function RequireAuth() {
  const { state } = useAuth();
  const location = useLocation();

  if (state.status === 'loading') return <FullPageSpinner label="Restoring your session…" />;
  if (state.status === 'anonymous') {
    const returnTo = `${location.pathname}${location.search}`;
    const params = new URLSearchParams({ returnTo });
    if (state.reason === 'expired') params.set('expired', '1');
    return <Navigate to={`/login?${params.toString()}`} replace />;
  }
  // Still on a generated temporary password (ADR-0032): the only page available is "Set your
  // new password". The API refuses everything else anyway (PASSWORD_CHANGE_REQUIRED); this
  // just sends the person straight to the one thing they can do.
  if (state.session.mustChangePassword && location.pathname !== CHANGE_PASSWORD_PATH) {
    const returnTo = `${location.pathname}${location.search}`;
    const query = returnTo === '/' ? '' : `?${new URLSearchParams({ returnTo }).toString()}`;
    return <Navigate to={`${CHANGE_PASSWORD_PATH}${query}`} replace />;
  }
  return <Outlet />;
}

/**
 * Page-level permission guard with a friendly explanation instead of a broken page.
 * `permission` may be a list: then ANY one of them opens the page (the web twin of the API's
 * requireAnyPermission — e.g. Tasks serve both receivers and pickers).
 */
export function RequirePermission({
  permission,
  children,
}: {
  permission: Permission | readonly Permission[];
  children: ReactNode;
}) {
  const { can, session } = useAuth();
  const anyOf = typeof permission === 'string' ? [permission] : permission;
  if (!anyOf.some((p) => can(p))) {
    return (
      <div className="py-16 text-center">
        <h1 className="text-2xl font-semibold">No access</h1>
        <p className="mt-2 text-slate-600">
          Your role ({session?.role ?? 'unknown'}) doesn&apos;t include the{' '}
          {anyOf.map((p, i) => (
            <span key={p}>
              {i > 0 && ' or '}
              <code className="rounded bg-slate-100 px-1">{p}</code>
            </span>
          ))}{' '}
          permission.
        </p>
      </div>
    );
  }
  return children;
}
