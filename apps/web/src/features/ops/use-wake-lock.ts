import { useEffect } from 'react';

/**
 * Keep the phone's screen on while `active` (Phase 8): an operator walking to a bin shouldn't
 * find a locked phone when they get there. Screen Wake Lock API; where it isn't supported
 * (older iPhones) nothing happens and the phone's own timeout applies.
 *
 * The browser drops the lock whenever the page is hidden (app switch, screen off), so it is
 * requested again when the page becomes visible.
 */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let sentinel: WakeLockSentinel | undefined;
    let cancelled = false;

    async function acquire() {
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (cancelled) void lock.release();
        else sentinel = lock;
      } catch {
        // refused (battery saver, page not visible): not worth bothering the operator
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void acquire();
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release();
    };
  }, [active]);
}
