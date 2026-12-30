import { useQueryClient } from '@tanstack/react-query';
import { ServerCrash } from 'lucide-react';
import { useEffect, useState } from 'react';
import { probeApi, useApiReachable } from '../lib/api-health';
import { useOnline } from '../lib/network';

const PROBE_EVERY_MS = 5_000;

/**
 * "The server can't be reached" strip under the header (Phase 10). Shown only when the browser
 * is online but API calls fail with NETWORK_ERROR (API down, restarting, proxy error). While
 * shown it checks the health endpoint every 5 s; when the API answers, the strip disappears and
 * the screen's data is refetched, so nobody has to press F5.
 *
 * Offline (no network at all) is a different message, owned by each layout.
 */
export function ConnectionBanner() {
  const online = useOnline();
  const reachable = useApiReachable();
  const queryClient = useQueryClient();
  const [checking, setChecking] = useState(false);
  const show = online && !reachable;

  useEffect(() => {
    if (!show) return;
    const timer = window.setInterval(() => {
      void probeApi().then((ok) => {
        if (ok) void queryClient.invalidateQueries({ refetchType: 'active' });
      });
    }, PROBE_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [show, queryClient]);

  if (!show) return null;

  async function checkNow() {
    setChecking(true);
    const ok = await probeApi();
    setChecking(false);
    if (ok) void queryClient.invalidateQueries({ refetchType: 'active' });
  }

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-amber-500 px-3 py-2 text-center text-sm font-medium text-slate-950 print:hidden"
    >
      <span>
        <ServerCrash className="mr-1 inline size-4 align-[-2px]" aria-hidden />
        Can't reach the WMS server. Retrying automatically…
      </span>
      <button
        type="button"
        onClick={() => void checkNow()}
        disabled={checking}
        className="rounded underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-slate-950 disabled:opacity-60"
      >
        {checking ? 'Checking…' : 'Check now'}
      </button>
    </div>
  );
}
