import { describe, expect, it } from 'vitest';
import { ASN_STATUSES, canAsnTransition, CreateAsnSchema, discrepancyFlags } from './inbound.js';
import { CompletePutawaySchema } from './tasks.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('ASN state machine', () => {
  it('follows the happy path and allows cancel only while OPEN', () => {
    expect(canAsnTransition('OPEN', 'ARRIVED')).toBe(true);
    expect(canAsnTransition('ARRIVED', 'RECEIVING')).toBe(true);
    expect(canAsnTransition('RECEIVING', 'RECEIVED')).toBe(true);
    expect(canAsnTransition('RECEIVED', 'CLOSED')).toBe(true);
    expect(canAsnTransition('OPEN', 'CANCELLED')).toBe(true);
    expect(canAsnTransition('ARRIVED', 'CANCELLED')).toBe(false);
  });

  it('never leaves a final state', () => {
    for (const to of ASN_STATUSES) {
      expect(canAsnTransition('CLOSED', to)).toBe(false);
      expect(canAsnTransition('CANCELLED', to)).toBe(false);
    }
  });
});

describe('discrepancyFlags', () => {
  it('flags short, over and damaged', () => {
    expect(discrepancyFlags(10, 10, 0)).toEqual([]);
    expect(discrepancyFlags(10, 9, 1)).toEqual(['DAMAGED']);
    expect(discrepancyFlags(10, 8, 0)).toEqual(['SHORT']);
    expect(discrepancyFlags(10, 11, 1)).toEqual(['OVER', 'DAMAGED']);
  });
});

describe('CreateAsnSchema', () => {
  it('normalises the number and rejects duplicate items with a field path', () => {
    const result = CreateAsnSchema.safeParse({
      asnNumber: ' asn-1001 ',
      supplierId: uuid(1),
      warehouseId: uuid(2),
      lines: [
        { itemId: uuid(3), expectedQty: 5 },
        { itemId: uuid(3), expectedQty: 2 },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual(['lines.1.itemId']);

    const ok = CreateAsnSchema.parse({
      asnNumber: ' asn-1001 ',
      supplierId: uuid(1),
      warehouseId: uuid(2),
      expectedDate: '',
      lines: [{ itemId: uuid(3), expectedQty: 10 }],
    });
    expect(ok.asnNumber).toBe('ASN-1001');
    expect(ok.expectedDate).toBeNull();
  });
});

describe('CompletePutawaySchema', () => {
  it('needs a note when the reason is OTHER', () => {
    const bad = CompletePutawaySchema.safeParse({ toLocationId: uuid(1), overrideReason: 'OTHER' });
    expect(bad.error?.issues[0]?.path).toEqual(['note']);
    expect(CompletePutawaySchema.parse({ toLocationId: uuid(1) }).overrideReason).toBeNull();
  });
});
