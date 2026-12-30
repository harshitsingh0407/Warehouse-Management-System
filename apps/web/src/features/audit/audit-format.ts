/**
 * Pure helpers for the audit log screen (unit-tested in audit-format.test.ts).
 */

/** "2026-12-21" (a date input's value, the user's own calendar day) → that day's local midnight. */
export function dayStartIso(day: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return undefined;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** The END of that day as the API's exclusive `to`: the next day's local midnight. */
export function dayEndExclusiveIso(day: string): string | undefined {
  const start = dayStartIso(day);
  if (!start) return undefined;
  const next = new Date(start);
  next.setDate(next.getDate() + 1); // calendar day, so a daylight-saving day still works
  return next.toISOString();
}

/** "inbound.receipt_voided" → "Inbound · receipt voided". */
export function actionLabel(action: string): string {
  const [area = '', ...rest] = action.split('.');
  const head = area.charAt(0).toUpperCase() + area.slice(1).replaceAll('-', ' ');
  const tail = rest.join(' ').replaceAll('_', ' ');
  return tail ? `${head} · ${tail}` : head;
}

/** A short, readable line from the details object: "qty: 5, condition: GOOD". */
export function detailsSummary(details: Record<string, unknown>, max = 4): string {
  const parts = Object.entries(details)
    .filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
    .slice(0, max)
    .map(([k, v]) => `${k}: ${String(v)}`);
  return parts.join(', ');
}
