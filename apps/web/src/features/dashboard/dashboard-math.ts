import type { Dashboard, MovementType } from '@wms/shared';

/**
 * Pure helpers for the dashboard (Phase 9): chart scale, "how long ago", and the "Needs
 * attention" list. No React, no fetch: unit-tested in dashboard-math.test.ts.
 */

// ------------------------------------------------------------------ chart scale

/**
 * A "nice" axis for values from 0 to `max`: ticks on round steps (1, 2, 5 × 10ⁿ) so the
 * gridlines read 0 / 50 / 100 / 150, never 0 / 37 / 74. Returns the top of the axis and the
 * ticks from 0 up. With no data the axis still has a sensible 0–4 range.
 */
export function niceScale(max: number, targetTicks = 4): { top: number; ticks: number[] } {
  if (!(max > 0)) return { top: 4, ticks: [0, 1, 2, 3, 4] };
  const rough = max / targetTicks;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= rough) ?? 10 * magnitude;
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(Math.round(v));
  return { top, ticks };
}

/** Axis label: in full under 10,000, compact (12K) above. */
export function formatTick(value: number): string {
  return value >= 10_000
    ? new Intl.NumberFormat('en', { notation: 'compact' }).format(value)
    : new Intl.NumberFormat('en').format(value);
}

/**
 * The movement types in the chart, in STACK ORDER, each with its fixed palette slot (the
 * dataviz reference palette, slots 1–5 in their validated order: adjacent segments stay
 * distinguishable for colour-blind readers). Colour follows the type, never its rank.
 */
export const MOVEMENT_SERIES: ReadonlyArray<{ type: MovementType; label: string; color: string }> =
  [
    { type: 'RECEIPT', label: 'Received', color: '#257de0' },
    { type: 'PICK', label: 'Picked', color: '#f47230' },
    { type: 'SHIP', label: 'Shipped', color: '#00b894' },
    { type: 'MOVE', label: 'Moved', color: '#f2a600' },
    { type: 'ADJUSTMENT', label: 'Adjusted', color: '#ee7fac' },
  ];

// ------------------------------------------------------------------ time

/** "12 s", "5 min", "2 h", "3 d": how long ago `from` was, seen at `now`. */
export function formatDuration(fromMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((nowMs - fromMs) / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

/** "Mon 28 Dec" for a YYYY-MM-DD calendar day (no time zone can move it). */
export function formatDay(date: string, style: 'short' | 'long' = 'short'): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(style === 'long' ? { year: 'numeric' } : {}),
  }).format(new Date(`${date}T00:00:00Z`));
}

// ------------------------------------------------------------------ needs attention

export interface AttentionItem {
  id: string;
  /** critical = act now; warning = look today. Shown with an icon + words, never colour alone. */
  severity: 'critical' | 'warning';
  title: string;
  detail: string;
  to: string;
}

/**
 * Turn the numbers into a short to-do list for the manager, most urgent first. Only sections
 * the caller can see contribute (a missing section simply adds nothing).
 */
export function attentionItems(d: Dashboard): AttentionItem[] {
  const items: AttentionItem[] = [];
  const wh = d.warehouse?.id ?? '';
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  if (d.outbound && d.outbound.dueOrLate > 0) {
    items.push({
      id: 'due',
      severity: 'critical',
      title: `${plural(d.outbound.dueOrLate, 'order')} due today or late`,
      detail: 'Ship-by date reached and not shipped yet.',
      to: '/outbound',
    });
  }
  const short = d.outbound?.byStatus.find((s) => s.status === 'PARTIALLY_ALLOCATED')?.count ?? 0;
  if (short > 0) {
    items.push({
      id: 'short',
      severity: 'critical',
      title: `${plural(short, 'order')} short of stock`,
      detail: 'Only part of the order could be reserved.',
      to: '/outbound?status=PARTIALLY_ALLOCATED',
    });
  }
  if (d.accuracy && d.accuracy.countsInReview > 0) {
    items.push({
      id: 'review',
      severity: 'warning',
      title: `${plural(d.accuracy.countsInReview, 'count')} waiting for approval`,
      detail: 'Stock stays unchanged until a manager approves the variances.',
      to: '/counts?status=REVIEW',
    });
  }
  const stale = d.work?.types.reduce((n, t) => n + t.staleOpen, 0) ?? 0;
  if (stale > 0) {
    items.push({
      id: 'stale',
      severity: 'warning',
      title: `${plural(stale, 'task')} waiting more than 4 h`,
      detail: 'Nobody has taken this work yet.',
      to: '/tasks',
    });
  }
  if (d.stock && d.stock.quarantineUnits > 0) {
    const bin = d.stock.quarantineBin;
    items.push({
      id: 'quarantine',
      severity: 'warning',
      title: `${plural(d.stock.quarantineUnits, 'unit')} in quarantine`,
      detail: 'Damaged or on hold: decide to return, scrap or release.',
      to: bin
        ? `/inventory/stock?locationId=${bin.id}&locationCode=${encodeURIComponent(bin.code)}`
        : `/inventory/stock?warehouseId=${wh}`,
    });
  }
  return items;
}
