import { z } from 'zod';
import { QuantitySchema } from './inventory.js';
import { CodeSchema, VersionSchema } from './master-data.js';
import { listResponseSchema } from './pagination.js';

/**
 * Inbound contracts (Phase 5): ASN → check-in → receiving → complete → putaway.
 *
 *   ASN (Advance Shipping Notice) — the supplier's "this is what is coming": header + lines
 *     (item × expected qty). Created by a manager before the truck arrives.
 *   Check-in — the truck is at a dock door: carrier, trailer number, which door.
 *   Receipt line — "9 × SKU-100 GOOD" counted at the dock. Each one posts a RECEIPT movement
 *     to the ledger (GOOD → the dock door, DAMAGED → the warehouse's QUARANTINE bin).
 *   Complete — receiving is over: discrepancies are fixed in the report and putaway tasks are
 *     created for the good stock waiting at the dock (see tasks.ts).
 *
 * One truck per ASN in v1: check-in fields live on the ASN itself (ADR-0018).
 */

// ---------------------------------------------------------------- lifecycle

/**
 *   OPEN ──check in──▶ ARRIVED ──first receipt──▶ RECEIVING ──complete──▶ RECEIVED ──putaway done──▶ CLOSED
 *     └──cancel──▶ CANCELLED                                     (nothing to put away) ──▶ CLOSED
 */
export const ASN_STATUSES = [
  'OPEN',
  'ARRIVED',
  'RECEIVING',
  'RECEIVED',
  'CLOSED',
  'CANCELLED',
] as const;
export const AsnStatusSchema = z.enum(ASN_STATUSES);
export type AsnStatus = z.infer<typeof AsnStatusSchema>;

export const ASN_STATUS_LABELS: Readonly<Record<AsnStatus, string>> = {
  OPEN: 'Open',
  ARRIVED: 'Arrived',
  RECEIVING: 'Receiving',
  RECEIVED: 'Received',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
};

/**
 * The only legal moves. The API checks every state change against this table (the service
 * throws ASN_INVALID_STATE otherwise); the web app uses it to decide which buttons to show.
 * ARRIVED → RECEIVED is allowed: a truck can turn out to carry nothing usable (all short).
 */
export const ASN_TRANSITIONS: Readonly<Record<AsnStatus, readonly AsnStatus[]>> = {
  OPEN: ['ARRIVED', 'CANCELLED'],
  ARRIVED: ['RECEIVING', 'RECEIVED', 'CLOSED'],
  RECEIVING: ['RECEIVED', 'CLOSED'],
  RECEIVED: ['CLOSED'],
  CLOSED: [],
  CANCELLED: [],
};

export function canAsnTransition(from: AsnStatus, to: AsnStatus): boolean {
  return ASN_TRANSITIONS[from].includes(to);
}

/** Receiving is possible while the truck is at the door and receiving isn't finished. */
export const ASN_RECEIVABLE: readonly AsnStatus[] = ['ARRIVED', 'RECEIVING'];

export const RECEIPT_CONDITIONS = ['GOOD', 'DAMAGED'] as const;
export const ReceiptConditionSchema = z.enum(RECEIPT_CONDITIONS);
export type ReceiptCondition = z.infer<typeof ReceiptConditionSchema>;

// ---------------------------------------------------------------- building blocks

const optionalText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(max).nullable(),
  );

const IsoDateTime = z.iso.datetime({ offset: true });
/** Calendar date without time ("2026-12-30"): when the supplier says the truck comes. */
const CalendarDate = z.preprocess(
  (v) => (v === '' ? null : v),
  z.iso.date('Use a date like 2026-12-30').nullable(),
);
const Ref = z.object({ id: z.uuid(), code: z.string() });

// ---------------------------------------------------------------- read models

export const AsnLineSchema = z.object({
  id: z.uuid(),
  lineNo: z.number().int(),
  itemId: z.uuid(),
  sku: z.string(),
  itemName: z.string(),
  expectedQty: z.number().int(),
  /** Sums of non-voided receipt lines. */
  receivedGood: z.number().int(),
  receivedDamaged: z.number().int(),
});
export type AsnLine = z.infer<typeof AsnLineSchema>;

export const ReceiptLineSchema = z.object({
  id: z.uuid(),
  asnLineId: z.uuid(),
  itemId: z.uuid(),
  sku: z.string(),
  qty: z.number().int(),
  condition: ReceiptConditionSchema,
  location: Ref,
  /** The RECEIPT movement in the ledger that put this stock on the shelf. */
  movementId: z.uuid(),
  note: z.string().nullable(),
  receivedBy: z.string().nullable(),
  createdAt: IsoDateTime,
  /** Voided = reversed by an opposite RECEIPT movement (the history keeps both). */
  voidedAt: IsoDateTime.nullable(),
  voidedBy: z.string().nullable(),
});
export type ReceiptLine = z.infer<typeof ReceiptLineSchema>;

export const AsnSummarySchema = z.object({
  id: z.uuid(),
  asnNumber: z.string(),
  status: AsnStatusSchema,
  supplier: Ref.extend({ name: z.string() }),
  warehouse: Ref,
  expectedDate: z.string().nullable(),
  lineCount: z.number().int(),
  expectedTotal: z.number().int(),
  receivedTotal: z.number().int(),
  version: VersionSchema,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AsnSummary = z.infer<typeof AsnSummarySchema>;

export const AsnSchema = AsnSummarySchema.extend({
  notes: z.string().nullable(),
  carrier: z.string().nullable(),
  trailerNo: z.string().nullable(),
  dockLocation: Ref.nullable(),
  arrivedAt: IsoDateTime.nullable(),
  receivedAt: IsoDateTime.nullable(),
  closedAt: IsoDateTime.nullable(),
  cancelledAt: IsoDateTime.nullable(),
  lines: z.array(AsnLineSchema),
  receipts: z.array(ReceiptLineSchema),
  /** Putaway progress after completion. */
  tasks: z.object({ open: z.number().int(), done: z.number().int() }),
});
export type Asn = z.infer<typeof AsnSchema>;

export const AsnListQuerySchema = z.object({
  /** ASN number or supplier code/name (contains, case-insensitive). */
  q: z.string().trim().max(100).optional(),
  status: AsnStatusSchema.optional(),
  supplierId: z.uuid().optional(),
  warehouseId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(500).optional(),
});
export type AsnListQuery = z.infer<typeof AsnListQuerySchema>;
export const AsnListResponseSchema = listResponseSchema(AsnSummarySchema);

// ---------------------------------------------------------------- commands

export const MAX_ASN_LINES = 200;

export const AsnLineInputSchema = z.object({
  itemId: z.uuid('Choose an item'),
  expectedQty: QuantitySchema,
});

const AsnLinesSchema = z
  .array(AsnLineInputSchema)
  .min(1, 'Add at least one line')
  .max(MAX_ASN_LINES, `At most ${MAX_ASN_LINES} lines`)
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

/** POST /asns — managers. Status starts OPEN. */
export const CreateAsnSchema = z.object({
  asnNumber: CodeSchema,
  supplierId: z.uuid('Choose a supplier'),
  warehouseId: z.uuid('Choose a warehouse'),
  expectedDate: CalendarDate.default(null),
  notes: optionalText(1000).default(null),
  lines: AsnLinesSchema,
});
export type CreateAsn = z.infer<typeof CreateAsnSchema>;

/** PATCH /asns/:id — only while OPEN. `lines`, when present, replaces the whole set. */
export const UpdateAsnSchema = z.object({
  version: VersionSchema,
  supplierId: z.uuid().optional(),
  expectedDate: CalendarDate.optional(),
  notes: optionalText(1000).optional(),
  lines: AsnLinesSchema.optional(),
});
export type UpdateAsn = z.infer<typeof UpdateAsnSchema>;

/** POST /asns/:id/check-in — the truck is at a dock door (a RECEIVING bin). */
export const CheckInSchema = z.object({
  carrier: z.string().trim().min(1, 'Carrier is required').max(100),
  trailerNo: optionalText(40).default(null),
  dockLocationId: z.uuid('Choose the dock door'),
});
export type CheckIn = z.infer<typeof CheckInSchema>;

/** POST /asns/:id/receipts — one counted quantity of one item in one condition. */
export const ReceiveSchema = z.object({
  itemId: z.uuid('Choose an item'),
  qty: QuantitySchema,
  condition: ReceiptConditionSchema.default('GOOD'),
  note: optionalText(500).default(null),
});
export type Receive = z.infer<typeof ReceiveSchema>;

// ---------------------------------------------------------------- discrepancy report

export const DISCREPANCY_FLAGS = ['SHORT', 'OVER', 'DAMAGED'] as const;
export const DiscrepancyFlagSchema = z.enum(DISCREPANCY_FLAGS);
export type DiscrepancyFlag = z.infer<typeof DiscrepancyFlagSchema>;

export const DiscrepancyLineSchema = z.object({
  asnLineId: z.uuid(),
  lineNo: z.number().int(),
  sku: z.string(),
  itemName: z.string(),
  expected: z.number().int(),
  good: z.number().int(),
  damaged: z.number().int(),
  /** (good + damaged) − expected: negative = short, positive = over. */
  variance: z.number().int(),
  flags: z.array(DiscrepancyFlagSchema),
});
export type DiscrepancyLine = z.infer<typeof DiscrepancyLineSchema>;

export const DiscrepancyReportSchema = z.object({
  asnId: z.uuid(),
  asnNumber: z.string(),
  status: AsnStatusSchema,
  supplier: z.string(),
  lines: z.array(DiscrepancyLineSchema),
  totals: z.object({
    expected: z.number().int(),
    good: z.number().int(),
    damaged: z.number().int(),
  }),
  /** True when every line arrived exactly as expected and undamaged. */
  clean: z.boolean(),
});
export type DiscrepancyReport = z.infer<typeof DiscrepancyReportSchema>;

/** Pure function shared by API and tests: what is wrong with one line. */
export function discrepancyFlags(expected: number, good: number, damaged: number) {
  const flags: DiscrepancyFlag[] = [];
  const received = good + damaged;
  if (received < expected) flags.push('SHORT');
  if (received > expected) flags.push('OVER');
  if (damaged > 0) flags.push('DAMAGED');
  return flags;
}
