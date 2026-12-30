/**
 * Compare the current record with a requested change and keep only what really differs.
 *
 * Used by every update, for three reasons:
 *  1. The audit log records exactly what changed: { name: { from: "Old", to: "New" } }.
 *  2. A PATCH that changes nothing does not bump `version` or write an audit row, so saving
 *     an unchanged form is harmless (and a CSV re-import reports rows as "unchanged").
 *  3. The UPDATE statement only touches the columns that changed.
 */
export type Changes = Record<string, { from: unknown; to: unknown }>;

function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    // Sets of values (e.g. barcodes): order doesn't matter.
    if (a.length !== b.length) return false;
    const sortedA = [...a].map(String).sort();
    const sortedB = [...b].map(String).sort();
    return sortedA.every((v, i) => v === sortedB[i]);
  }
  return a === b;
}

/** A requested change: any subset of fields; `undefined` means "not sent, leave as is". */
export type Patch<T> = { [K in keyof T]?: T[K] | undefined };

export function diff<T extends object>(
  current: T,
  patch: Patch<T>,
): { set: Partial<T>; changes: Changes } {
  const set: Partial<T> = {};
  const changes: Changes = {};
  for (const key of Object.keys(patch) as Array<keyof T>) {
    const next = patch[key];
    if (next === undefined) continue; // field not sent = leave as is
    if (!same(current[key], next)) {
      set[key] = next as T[keyof T];
      changes[String(key)] = { from: current[key], to: next };
    }
  }
  return { set, changes };
}
