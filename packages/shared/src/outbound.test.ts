import { describe, expect, it } from 'vitest';
import {
  canOrderTransition,
  CreateOrderSchema,
  ORDER_STATUSES,
  ShipOrderSchema,
} from './outbound.js';
import { NextTaskSchema, TASK_TYPES } from './tasks.js';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('order state machine', () => {
  it('follows the happy path', () => {
    expect(canOrderTransition('OPEN', 'ALLOCATED')).toBe(true);
    expect(canOrderTransition('ALLOCATED', 'PICKING')).toBe(true);
    expect(canOrderTransition('PICKING', 'PICKED')).toBe(true);
    expect(canOrderTransition('PICKED', 'SHIPPED')).toBe(true);
  });

  it('lets a partial order be re-allocated or released as is', () => {
    expect(canOrderTransition('OPEN', 'PARTIALLY_ALLOCATED')).toBe(true);
    expect(canOrderTransition('PARTIALLY_ALLOCATED', 'PARTIALLY_ALLOCATED')).toBe(true);
    expect(canOrderTransition('PARTIALLY_ALLOCATED', 'ALLOCATED')).toBe(true);
    expect(canOrderTransition('PARTIALLY_ALLOCATED', 'PICKING')).toBe(true);
  });

  it('allows cancel only before picking starts, and never leaves a final state', () => {
    expect(canOrderTransition('ALLOCATED', 'CANCELLED')).toBe(true);
    expect(canOrderTransition('PICKING', 'CANCELLED')).toBe(false);
    expect(canOrderTransition('OPEN', 'SHIPPED')).toBe(false);
    for (const to of ORDER_STATUSES) {
      expect(canOrderTransition('SHIPPED', to)).toBe(false);
      expect(canOrderTransition('CANCELLED', to)).toBe(false);
    }
  });
});

describe('CreateOrderSchema', () => {
  it('normalises the number and rejects duplicate items with a field path', () => {
    const bad = CreateOrderSchema.safeParse({
      orderNumber: 'so-5001',
      customerId: uuid(1),
      warehouseId: uuid(2),
      lines: [
        { itemId: uuid(3), qty: 1 },
        { itemId: uuid(3), qty: 2 },
      ],
    });
    expect(bad.error?.issues.map((i) => i.path.join('.'))).toEqual(['lines.1.itemId']);

    const ok = CreateOrderSchema.parse({
      orderNumber: ' so-5001 ',
      customerId: uuid(1),
      warehouseId: uuid(2),
      shipBy: '',
      lines: [{ itemId: uuid(3), qty: 2 }],
    });
    expect(ok.orderNumber).toBe('SO-5001');
    expect(ok.shipBy).toBeNull();
  });
});

describe('ShipOrderSchema / tasks', () => {
  it('needs a carrier; tracking number is optional', () => {
    expect(ShipOrderSchema.safeParse({ carrier: ' ' }).success).toBe(false);
    expect(ShipOrderSchema.parse({ carrier: 'BlueDart', trackingNo: '' }).trackingNo).toBeNull();
  });

  it('knows PICK tasks and an optional type for "next task"', () => {
    expect(TASK_TYPES).toContain('PICK');
    expect(NextTaskSchema.parse({})).toEqual({});
  });
});
