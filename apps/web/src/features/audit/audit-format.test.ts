import { describe, expect, it } from 'vitest';
import { titleFor } from '../../lib/page-title';
import { actionLabel, dayEndExclusiveIso, dayStartIso, detailsSummary } from './audit-format';

describe('audit date range', () => {
  it("turns the user's calendar day into [local midnight, next local midnight)", () => {
    const start = dayStartIso('2026-12-21')!;
    const end = dayEndExclusiveIso('2026-12-21')!;
    expect(new Date(start).getDate()).toBe(21);
    expect(new Date(start).getHours()).toBe(0);
    expect(new Date(end).getDate()).toBe(22);
    expect(new Date(end).getHours()).toBe(0);
  });

  it('rejects anything that is not YYYY-MM-DD', () => {
    expect(dayStartIso('21/12/2026')).toBeUndefined();
    expect(dayEndExclusiveIso('')).toBeUndefined();
  });
});

describe('audit labels', () => {
  it('makes actions readable', () => {
    expect(actionLabel('inbound.receipt_voided')).toBe('Inbound · receipt voided');
    expect(actionLabel('auth.login.failed')).toBe('Auth · login failed');
    expect(actionLabel('master-data')).toBe('Master data');
  });

  it('summarises simple detail values only', () => {
    expect(detailsSummary({ qty: 5, condition: 'GOOD', lines: [1, 2], note: null })).toBe(
      'qty: 5, condition: GOOD',
    );
  });
});

describe('page titles', () => {
  it('builds "Heading · WMS" and falls back to WMS', () => {
    expect(titleFor('  Audit   log ')).toBe('Audit log · WMS');
    expect(titleFor(undefined)).toBe('WMS');
  });
});
