import { describe, expect, it } from 'vitest';
import {
  canCountTransition,
  COUNT_STATUSES,
  CompleteCountSchema,
  CreateCountSchema,
  recountSuggested,
} from './counts.js';
import { TASK_TYPES } from './tasks.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('count state machine', () => {
  it('counts, reviews, recounts and closes', () => {
    expect(canCountTransition('COUNTING', 'REVIEW')).toBe(true);
    expect(canCountTransition('REVIEW', 'COUNTING')).toBe(true);
    expect(canCountTransition('REVIEW', 'CLOSED')).toBe(true);
    expect(canCountTransition('COUNTING', 'CLOSED')).toBe(false);
  });

  it('never leaves a final state', () => {
    for (const to of COUNT_STATUSES) {
      expect(canCountTransition('CLOSED', to)).toBe(false);
      expect(canCountTransition('CANCELLED', to)).toBe(false);
    }
  });
});

describe('recountSuggested', () => {
  it('flags 5+ units or more than 10 %, and anything found where nothing was expected', () => {
    expect(recountSuggested(7, 7)).toBe(false);
    expect(recountSuggested(7, 6)).toBe(true); // 14 %
    expect(recountSuggested(100, 96)).toBe(false); // 4 units, 4 %
    expect(recountSuggested(100, 95)).toBe(true); // 5 units
    expect(recountSuggested(0, 1)).toBe(true);
    expect(recountSuggested(0, 0)).toBe(false);
  });
});

describe('count commands', () => {
  it('rejects a bin listed twice with its index as path', () => {
    const bad = CreateCountSchema.safeParse({
      warehouseId: uuid(1),
      locationIds: [uuid(2), uuid(2)],
    });
    expect(bad.error?.issues.map((i) => i.path.join('.'))).toEqual(['locationIds.1']);
    expect(
      CreateCountSchema.parse({ warehouseId: uuid(1), locationIds: [uuid(2)] }).notes,
    ).toBeNull();
  });

  it('accepts an empty bin and zero, refuses negatives and duplicate items', () => {
    expect(CompleteCountSchema.safeParse({ scannedLocationId: uuid(1), lines: [] }).success).toBe(
      true,
    );
    const bad = CompleteCountSchema.safeParse({
      scannedLocationId: uuid(1),
      lines: [
        { itemId: uuid(2), countedQty: 0 },
        { itemId: uuid(2), countedQty: -1 },
      ],
    });
    expect(bad.error?.issues.map((i) => i.path.join('.')).sort()).toEqual([
      'lines.1.countedQty',
      'lines.1.itemId',
    ]);
  });

  it('knows COUNT tasks', () => {
    expect(TASK_TYPES).toContain('COUNT');
  });
});
