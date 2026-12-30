import { LogOut, Monitor, WifiOff } from 'lucide-react';
import { useMemo } from 'react';
import { Link, Outlet, useNavigate } from 'react-router';
import { RouteFocusAndTitle, SkipLink } from '../../app/route-a11y';
import { MAIN_ID } from '../../lib/page-title';
import { ConnectionBanner } from '../../components/connection-banner';
import { useOnline } from '../../lib/network';
import { cn } from '../../lib/utils';
import { useAuth } from '../auth/use-auth';
import { ScanSettingsContext, type ScanSettings } from '../scan/scan-settings';
import { OPS_TASK_ROUTES, TaskRoutesContext } from '../tasks/task-routes';

/** A phone or tablet (finger, not mouse): there the soft keyboard is hidden until asked for. */
function isTouchDevice(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
}

/**
 * The operator view's shell (/ops, Phase 8). Built for one hand on a phone:
 *   - no desktop navigation: home, the task, back — nothing else to get lost in;
 *   - `class="ops"` switches shared components to thumb-sized targets (the `ops:` variant);
 *   - scan fields beep / vibrate and keep the soft keyboard closed on touch devices;
 *   - task screens link and navigate within /ops (TaskRoutesContext);
 *   - a red bar says when the connection is gone, so nobody wonders why nothing happens.
 * `min-h-dvh`: the "dynamic" viewport height, which excludes the phone browser's address bar.
 */
export function OpsLayout() {
  const { session, signOut } = useAuth();
  const navigate = useNavigate();
  const online = useOnline();
  const scanSettings = useMemo<ScanSettings>(
    () => ({ feedback: true, hideSoftKeyboard: isTouchDevice() }),
    [],
  );

  async function handleSignOut() {
    await signOut();
    void navigate('/login', { replace: true });
  }

  return (
    <ScanSettingsContext value={scanSettings}>
      <TaskRoutesContext value={OPS_TASK_ROUTES}>
        <div className="ops min-h-dvh bg-slate-100">
          <SkipLink />
          <RouteFocusAndTitle />
          <header className="sticky top-0 z-20 bg-slate-900 text-white">
            <div className="mx-auto flex max-w-lg items-center justify-between gap-2 px-3 py-2">
              <Link to="/ops" className="flex items-center gap-2 py-2 text-lg font-semibold">
                <span
                  aria-hidden
                  className={cn('size-2.5 rounded-full', online ? 'bg-emerald-400' : 'bg-red-500')}
                />
                WMS
                <span className="sr-only">{online ? '(online)' : '(offline)'}</span>
              </Link>
              <div className="flex items-center gap-1">
                <span className="mr-1 max-w-32 truncate text-sm text-slate-300">
                  {session?.user.displayName}
                </span>
                <Link
                  to="/"
                  aria-label="Open the full app"
                  title="Full app"
                  className="grid size-12 place-items-center rounded-md text-slate-200 hover:bg-white/10"
                >
                  <Monitor className="size-5" />
                </Link>
                <button
                  type="button"
                  aria-label="Sign out"
                  title="Sign out"
                  onClick={() => void handleSignOut()}
                  className="grid size-12 place-items-center rounded-md text-slate-200 hover:bg-white/10"
                >
                  <LogOut className="size-5" />
                </button>
              </div>
            </div>
            {!online && (
              <div role="status" className="bg-red-600 px-3 py-2 text-center text-sm font-medium">
                <WifiOff className="mr-1 inline size-4 align-[-2px]" aria-hidden />
                No connection. Keep scanning: your work is kept and sent when you are back online.
              </div>
            )}
            <ConnectionBanner />
          </header>
          <main id={MAIN_ID} tabIndex={-1} className="mx-auto max-w-lg px-3 py-4 outline-none">
            <Outlet />
          </main>
        </div>
      </TaskRoutesContext>
    </ScanSettingsContext>
  );
}
