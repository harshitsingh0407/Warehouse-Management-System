import { useCallback, useEffect, useState } from 'react';

/**
 * Work in progress on a task screen survives a reload or a dropped connection (Phase 8,
 * ADR-0025): the scanned bin, the items counted so far — and the Idempotency-Key.
 *
 * Why keep the key? If Confirm reached the server but the answer was lost (Wi-Fi gone between
 * aisles), pressing Confirm again after a reload must send the SAME key, so the server replays
 * its stored answer instead of posting the stock change twice (ADR-0016).
 *
 * sessionStorage, not localStorage: it belongs to this browser tab and disappears when the tab
 * closes, so a half-done count never resurfaces days later on a shared device.
 */

const PREFIX = 'wms:task-draft:v1:';

type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'setItem' | 'removeItem'>;

/** The stored draft merged over `fallback` (tolerates older shapes); `fallback` if none or broken. */
export function readDraft<T extends object>(
  storage: ReadableStorage | undefined,
  taskId: string,
  fallback: T,
): T {
  try {
    const raw = storage?.getItem(PREFIX + taskId);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    return { ...fallback, ...(parsed as Partial<T>) };
  } catch {
    return fallback; // corrupt JSON or storage blocked (private mode): start fresh
  }
}

export function writeDraft(storage: WritableStorage | undefined, taskId: string, value: object) {
  try {
    storage?.setItem(PREFIX + taskId, JSON.stringify(value));
  } catch {
    // Quota exceeded or storage disabled: the screen still works, only without the safety net.
  }
}

export function clearDraft(storage: WritableStorage | undefined, taskId: string) {
  try {
    storage?.removeItem(PREFIX + taskId);
  } catch {
    // ignore, as above
  }
}

function tabStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

/**
 * useState for a task screen's draft, mirrored to sessionStorage while the task is `active`.
 * When the task is finished (or opened already finished) the stored draft is removed.
 * Returns [draft, update(patch), reset()].
 */
export function useTaskDraft<T extends object>(taskId: string, initial: () => T, active: boolean) {
  const [draft, setDraft] = useState<T>(() =>
    active ? readDraft(tabStorage(), taskId, initial()) : initial(),
  );

  useEffect(() => {
    if (active) writeDraft(tabStorage(), taskId, draft);
    else clearDraft(tabStorage(), taskId);
  }, [taskId, draft, active]);

  const update = useCallback((patch: Partial<T> | ((current: T) => Partial<T>)) => {
    setDraft((current) => ({
      ...current,
      ...(typeof patch === 'function' ? patch(current) : patch),
    }));
  }, []);

  const reset = useCallback(() => {
    clearDraft(tabStorage(), taskId);
    setDraft(initial());
    // `initial` is a fresh arrow each render; the draft only depends on the task id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  return [draft, update, reset] as const;
}
