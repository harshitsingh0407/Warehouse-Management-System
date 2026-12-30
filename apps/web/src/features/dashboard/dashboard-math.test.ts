import { describe, expect, it } from 'vitest';
import type { Dashboard } from '@wms/shared';
import { attentionItems, formatDay, formatDuration, formatTick, niceScale } from './dashboard-math';

describe('niceScale', () => {
  it('rounds the axis up to 1-2-5 steps', () => {
    expect(niceScale(37)).toEqual({ top: 40, ticks: [0, 10, 20, 30, 40] });
    expect(niceScale(140)).toEqual({ top: 150, ticks: [0, 50, 100, 150] });
    expect(niceScale(7)).toEqual({ top: 8, ticks: [0, 2, 4, 6, 8] });
  });
  it('keeps a usable axis without data', () => {
    expect(niceScale(0)).toEqual({ top: 4, ticks: [0, 1, 2, 3, 4] });
  });
  it('labels ticks in full below 10,000 and compact above', () => {
    expect(formatTick(2500)).toBe('2,500');
    expect(formatTick(20000)).toBe('20K');
  });
});

describe('time formatting', () => {
  it('says how long ago in the largest sensible unit', () => {
    const now = 1_000_000_000;
    expect(formatDuration(now - 12_000, now)).toBe('12 s');
    expect(formatDuration(now - 5 * 60_000, now)).toBe('5 min');
    expect(formatDuration(now - 2 * 3_600_000, now)).toBe('2 h');
    expect(formatDuration(now - 3 * 86_400_000, now)).toBe('3 d');
    expect(formatDuration(now + 5_000, now)).toBe('0 s'); // clock skew never shows "-5 s"
  });
  it('formats a calendar day without shifting it by the browser time zone', () => {
    expect(formatDay('2026-12-28')).toBe('Mon 28 Dec');
  });
});

describe('attentionItems', () => {
  const base: Dashboard = {
    generatedAt: '2026-12-28T10:00:00.000Z',
    warehouses: [],
    warehouse: {
      id: '01a2bd88-c6dd-7579-a683-a1fc667e6cfa',
      code: 'MAIN',
      name: 'Main',
      timezone: 'UTC',
    },
    today: '2026-12-28',
  };

  it('is empty when nothing needs a decision', () => {
    expect(attentionItems(base)).toEqual([]);
  });

  it('lists urgent items first and links each to its list', () => {
    const items = attentionItems({
      ...base,
      outbound: {
        byStatus: [{ status: 'PARTIALLY_ALLOCATED', count: 2 }],
        ordersShippedToday: 0,
        unitsShippedToday: 0,
        dueOrLate: 1,
      },
      accuracy: {
        windowDays: 30,
        binsCounted: 0,
        binsExact: 0,
        accuracyPct: null,
        countsInReview: 1,
        unitsAdjustedNet: null,
        unitsAdjustedAbs: null,
      },
      stock: {
        unitsOnHand: 10,
        unitsAllocated: 0,
        skusInStock: 1,
        storageBinsUsed: 1,
        storageBinsTotal: 2,
        quarantineUnits: 3,
        quarantineBin: { id: '01a2bd88-c6dd-7579-a683-a1fc667e6cfb', code: 'QUARANTINE' },
      },
    });
    expect(items.map((i) => [i.id, i.severity, i.title])).toEqual([
      ['due', 'critical', '1 order due today or late'],
      ['short', 'critical', '2 orders short of stock'],
      ['review', 'warning', '1 count waiting for approval'],
      ['quarantine', 'warning', '3 units in quarantine'],
    ]);
    expect(items.at(-1)?.to).toBe(
      '/inventory/stock?locationId=01a2bd88-c6dd-7579-a683-a1fc667e6cfb&locationCode=QUARANTINE',
    );
  });
});
