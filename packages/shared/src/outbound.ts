import { z } from 'zod';
import { QuantitySchema } from './inventory.js';
import { CodeSchema, VersionSchema } from './master-data.js';
import { listResponseSchema } from './pagination.js';

/**
 * Outbound contracts (Phase 6): order → allocate → release → pick → ship.
 *
 *   Sales order — a customer's request: header + lines (item × ordered qty).
 *   Allocation  — a RESERVATION of n units of an item in one storage bin for one order line.
 *                 Nothing moves; the bin's `allocated` goes up, so `available` goes down and no
 *                 other order (or move) can take those units (ADR-0020).
 *   Release     — turn the reservations into PICK tasks (one per allocation).
 *   Pick        — the operator scans the bin and the item; the units move to the STAGING bin
 *                 and the reservation moves with them (PICK movement).
 *   Ship        — carrier + tracking number; the staged units leave the building (SHIP movement).
 */

// ---------------------------------------------------------------- lifecycle

/**
 *   OPEN ──allocate──▶ ALLOCATED ─────────────release──▶ PICKING ──last pick──▶ PICKED ──ship──▶ SHIPPED
 *     │          └──▶ PARTIALLY_ALLOCATED ──(re-allocate / release as is)──┘
 *     └── cancel (also from ALLOCATED / PARTIALLY_ALLOCATED) ──▶ CANCELLED
 */
export const ORDER_STATUSES = [
  'OPEN',
  'PARTIALLY_ALLOCATED',
  'ALLOCATED',
  'PICKING',
  'PICKED',
  'SHIPPED',
  'CANCELLED',
] as const;
export const OrderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const ORDER_STATUS_LABELS: Readonly<Record<OrderStatus, string>> = {
  OPEN: 'Open',
  PARTIALLY_ALLOCATED: 'Partially allocated',
  ALLOCATED: 'Allocated',
  PICKING: 'Picking',
  PICKED: 'Picked',
  SHIPPED: 'Shipped',
  CANCELLED: 'Cancelled',
};

/**
 * The only legal moves (API enforces, web hides buttons). PARTIALLY_ALLOCATED → itself is a
 * re-allocation that found some, but still not all, of the missing stock.
 */
export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  OPEN: ['ALLOCATED', 'PARTIALLY_ALLOCATED', 'CANCELLED'],
  PARTIALLY_ALLOCATED: ['ALLOCATED', 'PARTIALLY_ALLOCATED', 'PICKING', 'CANCELLED'],
  ALLOCATED: ['PICKING', 'CANCELLED'],
  PICKING: ['PICKED'],
  PICKED: ['SHIPPED'],
  SHIPPED: [],
  CANCELLED: [],
};

export function canOrderTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/** Allocation (first time or "try again") is possible in these states. */
export const ORDER_ALLOCATABLE: readonly OrderStatus[] = ['OPEN', 'PARTIALLY_ALLOCATED'];

export const ALLOCATION_STATUSES = ['ACTIVE', 'PICKED', 'SHIPPED', 'RELEASED'] as const;
export const AllocationStatusSchema = z.enum(ALLOCATION_STATUSES);
export type AllocationStatus = z.infer<typeof AllocationStatusSchema>;

// ---------------------------------------------------------------- building blocks

const optionalText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(max).nullable(),
  );
const IsoDateTime = z.iso.datetime({ offset: true });
const CalendarDate = z.preprocess(
  (v) => (v === '' ? null : v),
  z.iso.date('Use a date like 2026-12-30').nullable(),
);
const Ref = z.object({ id: z.uuid(), code: z.string() });

// ---------------------------------------------------------------- read models

export const OrderLineSchema = z.object({
  id: z.uuid(),
  lineNo: z.number().int(),
  itemId: z.uuid(),
  sku: z.string(),
  itemName: z.string(),
  orderedQty: z.number().int(),
  /** Reserved for this line and not released: ACTIVE + PICKED + SHIPPED allocations. */
  allocatedQty: z.number().int(),
  pickedQty: z.number().int(),
  shippedQty: z.number().int(),
});
export type OrderLine = z.infer<typeof OrderLineSchema>;

export const AllocationSchema = z.object({
  id: z.uuid(),
  orderLineId: z.uuid(),
  itemId: z.uuid(),
  sku: z.string(),
  /** The storage bin the units were reserved in (and are picked from). */
  location: Ref,
  qty: z.number().int(),
  status: AllocationStatusSchema,
  taskId: z.uuid().nullable(),
  createdAt: IsoDateTime,
});
export type Allocation = z.infer<typeof AllocationSchema>;

export const ShipmentSchema = z.object({
  id: z.uuid(),
  carrier: z.string(),
  trackingNo: z.string().nullable(),
  /** The SHIP movement in the ledger. */
  movementId: z.uuid(),
  shippedBy: z.string().nullable(),
  shippedAt: IsoDateTime,
});
export type Shipment = z.infer<typeof ShipmentSchema>;

export const OrderSummarySchema = z.object({
  id: z.uuid(),
  orderNumber: z.string(),
  status: OrderStatusSchema,
  customer: Ref.extend({ name: z.string() }),
  warehouse: Ref,
  shipBy: z.string().nullable(),
  lineCount: z.number().int(),
  orderedTotal: z.number().int(),
  allocatedTotal: z.number().int(),
  version: VersionSchema,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrderSummary = z.infer<typeof OrderSummarySchema>;

export const OrderSchema = OrderSummarySchema.extend({
  notes: z.string().nullable(),
  allocatedAt: IsoDateTime.nullable(),
  releasedAt: IsoDateTime.nullable(),
  pickedAt: IsoDateTime.nullable(),
  shippedAt: IsoDateTime.nullable(),
  cancelledAt: IsoDateTime.nullable(),
  lines: z.array(OrderLineSchema),
  allocations: z.array(AllocationSchema),
  /** Pick progress after release. */
  tasks: z.object({ open: z.number().int(), done: z.number().int() }),
  shipment: ShipmentSchema.nullable(),
});
export type Order = z.infer<typeof OrderSchema>;

export const OrderListQuerySchema = z.object({
  /** Order number or customer code/name (contains, case-insensitive). */
  q: z.string().trim().max(100).optional(),
  status: OrderStatusSchema.optional(),
  customerId: z.uuid().optional(),
  warehouseId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(500).optional(),
});
export type OrderListQuery = z.infer<typeof OrderListQuerySchema>;
export const OrderListResponseSchema = listResponseSchema(OrderSummarySchema);

// ---------------------------------------------------------------- commands

export const MAX_ORDER_LINES = 200;

export const OrderLineInputSchema = z.object({
  itemId: z.uuid('Choose an item'),
  qty: QuantitySchema,
});

const OrderLinesSchema = z
  .array(OrderLineInputSchema)
  .min(1, 'Add at least one line')
  .max(MAX_ORDER_LINES, `At most ${MAX_ORDER_LINES} lines`)
  .superRefine((lines, ctx) => {
    const seen = new Set<string>();
    lines.forEach((l, i) => {
      if (seen.has(l.itemId)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'itemId'],
          message: 'This item is already on another line',
        });
      }
      seen.add(l.itemId);
    });
  });

/** POST /orders — managers. Status starts OPEN. */
export const CreateOrderSchema = z.object({
  orderNumber: CodeSchema,
  customerId: z.uuid('Choose a customer'),
  warehouseId: z.uuid('Choose a warehouse'),
  shipBy: CalendarDate.default(null),
  notes: optionalText(1000).default(null),
  lines: OrderLinesSchema,
});
export type CreateOrder = z.infer<typeof CreateOrderSchema>;

/** PATCH /orders/:id — only while OPEN. `lines`, when present, replaces the whole set. */
export const UpdateOrderSchema = z.object({
  version: VersionSchema,
  customerId: z.uuid().optional(),
  shipBy: CalendarDate.optional(),
  notes: optionalText(1000).optional(),
  lines: OrderLinesSchema.optional(),
});
export type UpdateOrder = z.infer<typeof UpdateOrderSchema>;

/** POST /orders/:id/ship — PICKED → SHIPPED. */
export const ShipOrderSchema = z.object({
  carrier: z.string().trim().min(1, 'Carrier is required').max(100),
  trackingNo: optionalText(60).default(null),
});
export type ShipOrder = z.infer<typeof ShipOrderSchema>;

// ---------------------------------------------------------------- packing slip

export const PackingSlipSchema = z.object({
  orderId: z.uuid(),
  orderNumber: z.string(),
  status: OrderStatusSchema,
  warehouse: z.object({ code: z.string(), name: z.string() }),
  customer: z.object({
    code: z.string(),
    name: z.string(),
    /** Address lines ready to print, empty parts left out. */
    address: z.array(z.string()),
  }),
  shipment: ShipmentSchema.nullable(),
  lines: z.array(
    z.object({
      lineNo: z.number().int(),
      sku: z.string(),
      itemName: z.string(),
      uom: z.string(),
      ordered: z.number().int(),
      shipped: z.number().int(),
      /** ordered − shipped (no backorders in v1: the rest is not coming). */
      short: z.number().int(),
    }),
  ),
  totals: z.object({ ordered: z.number().int(), shipped: z.number().int() }),
});
export type PackingSlip = z.infer<typeof PackingSlipSchema>;
