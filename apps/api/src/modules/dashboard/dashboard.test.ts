import { describe, expect, it } from 'vitest';
import { permissionsForRole } from '@wms/shared';
import { accuracyPercent, fillMovementDays, visibleSections } from './dashboard.service.js';

/** The pure parts of the dashboard service: no database needed. */
describe('dashboard service helpers', () => {
  it('decides sections from permissions, not roles', () => {
    expect(visibleSections(permissionsForRole('manager'))).toEqual({
      stock: true,
      movements: true,
      accuracy: true,
      accuracyUnits: true,
      inbound: true,
      outbound: true,
      taskTypes: ['PUTAWAY', 'PICK', 'COUNT'],
    });
    // A viewer reads everything but may not see written-off units.
    expect(visibleSections(permissionsForRole('viewer')).accuracyUnits).toBe(false);
    // A hypothetical "inbound clerk": only inbound and its put-away tasks.
    expect(visibleSections(['inbound:read'])).toEqual({
      stock: false,
      movements: false,
      accuracy: false,
      accuracyUnits: false,
      inbound: true,
      outbound: false,
      taskTypes: ['PUTAWAY'],
    });
    expect(visibleSections([]).taskTypes).toEqual([]);
  });

  it('fills every day of the window with zeros, oldest first, across a month end', () => {
    const days = fillMovementDays('2026-03-02', 4, [
      { day: '2026-02-28', type: 'RECEIPT', units: 7 },
      { day: '2026-03-02', type: 'SHIP', units: 3 },
      { day: '2026-03-02', type: 'SHIP', units: 2 },
      { day: '2026-01-01', type: 'RECEIPT', units: 99 }, // outside: ignored
    ]);
    expect(days.map((d) => d.date)).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
      '2026-03-02',
    ]);
    expect(days[1]).toMatchObject({ RECEIPT: 7 });
    expect(days[3]).toMatchObject({ SHIP: 5, RECEIPT: 0 });
  });

  it('rounds accuracy to one decimal and has no value without counts', () => {
    expect(accuracyPercent(0, 0)).toBeNull();
    expect(accuracyPercent(3, 2)).toBe(66.7);
    expect(accuracyPercent(8, 8)).toBe(100);
  });
});
