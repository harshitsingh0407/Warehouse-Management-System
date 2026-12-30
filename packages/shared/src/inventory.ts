import { z } from 'zod';
import { LocationTypeSchema } from './master-data.js';
import { BooleanQuerySchema, listResponseSchema } from './pagination.js';

/**
 * Inventory contracts (Phase 4). Two kinds of records, like a bank account (ADR-0005):
 *
 *   Ledger entry (inventory_transactions) — one immutable row per stock change in one bin:
 *     "+10 SKU-100 at DOCK-01, RECEIPT, by alice, 09:14". Never edited, never deleted.
 *   Balance (inventory_balances) — the running total per bin × item: on hand and allocated.
 *     Kept in step with the ledger inside the same transaction, so screens read it fast.
 *
 * available = onHand − allocated: what can still be promised to a new order.
 */

// ---------------------------------------------------------------- vocabularies

/**
 * Why stock changed. A MOVE is written as TWO entries with the same movementId (−n in the
 * source bin, +n in the destination): double entry, so totals always add up.
 *   RECEIPT    goods arrived (Phase 5)       PICK  taken from a bin for an order (Phase 6)
 *   MOVE       bin → bin (putaway, transfer) SHIP  left the building (Phase 6)
 *   ADJUSTMENT manual correction with a reason (this phase; counts in Phase 7)
 */
export const MOVEMENT_TYPES = ['RECEIPT', 'MOVE', 'ADJUSTMENT', 'PICK', 'SHIP'] as const;
export const MovementTypeSchema = z.enum(MOVEMENT_TYPES);
export type MovementType = z.infer<typeof MovementTypeSchema>;

/** Every adjustment must say why: auditors and managers filter the ledger by these. */
export const ADJUSTMENT_REASONS = [
  'INITIAL_STOCK',
  'FOUND',
  'LOST',
  'DAMAGED',
  'COUNT_VARIANCE',
  'DATA_CORRECTION',
] as const;
export const AdjustmentReasonSchema = z.enum(ADJUSTMENT_REASONS);
export type AdjustmentReason = z.infer<typeof AdjustmentReasonSchema>;

export const ADJUSTMENT_REASON_LABELS: Readonly<Record<AdjustmentReason, string>> = {
  INITIAL_STOCK: 'Initial stock',
  FOUND: 'Found',
  LOST: 'Lost / missing',
  DAMAGED: 'Damaged',
  COUNT_VARIANCE: 'Count variance',
  DATA_CORRECTION: 'Data correction',
};

/** v1 counts whole eaches. The ceiling stops typos ("10000000") from becoming stock. */
export const MAX_QTY = 1_000_000;
export const QuantitySchema = z
  .number({ error: 'Enter a quantity' })
  .int('Whole units only')
  .positive('Must be more than 0')
  .max(MAX_QTY, `At most ${MAX_QTY.toLocaleString('en')}`);

const NoteSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().trim().max(500).nullable(),
);

// ---------------------------------------------------------------- idempotency

/**
 * Every POST that changes stock carries an `Idempotency-Key` header: a random id the client
 * makes once per user action (a UUID). If the same request arrives twice (double tap, retry
 * after a timeout) the second gets the first's stored response and stock moves only once.
 */
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const IdempotencyKeySchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_.:-]{8,200}$/, '8–200 characters: letters, digits, "_", "-", ".", ":"');

// ---------------------------------------------------------------- balances

export const BalanceSchema = z.object({
  id: z.uuid(),
  warehouseId: z.uuid(),
  warehouseCode: z.string(),
  locationId: z.uuid(),
  locationCode: z.string(),
  locationPath: z.string(),
  locationType: LocationTypeSchema,
  itemId: z.uuid(),
  sku: z.string(),
  itemName: z.string(),
  onHand: z.number().int(),
  allocated: z.number().int(),
  available: z.number().int(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type Balance = z.infer<typeof BalanceSchema>;

export const BalanceListQuerySchema = z.object({
  /** Search SKU, item name or location code (contains, case-insensitive). */
  q: z.string().trim().max(100).optional(),
  warehouseId: z.uuid().optional(),
  /** A bin, or any location: then the whole subtree under it (zone A → all its bins). */
  locationId: z.uuid().optional(),
  itemId: z.uuid().optional(),
  /** Default true: bins that once held the item but are now empty are hidden. */
  hideZero: BooleanQuerySchema.default(true),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(500).optional(),
});
export type BalanceListQuery = z.infer<typeof BalanceListQuerySchema>;
export const BalanceListResponseSchema = listResponseSchema(BalanceSchema);

// ---------------------------------------------------------------- ledger

export const LedgerEntrySchema = z.object({
  id: z.uuid(),
  /** Shared by the entries of one movement (both legs of a MOVE). */
  movementId: z.uuid(),
  type: MovementTypeSchema,
  warehouseCode: z.string(),
  locationId: z.uuid(),
  locationCode: z.string(),
  itemId: z.uuid(),
  sku: z.string(),
  itemName: z.string(),
  /** Signed change: +10 in, −3 out. Never 0. */
  qtyDelta: z.number().int(),
  /** On hand in this bin right after this entry: the "running balance" column. */
  balanceAfter: z.number().int(),
  reason: AdjustmentReasonSchema.nullable(),
  note: z.string().nullable(),
  /** Business document this came from, e.g. "ASN-1001" (Phase 5+). */
  reference: z.string().nullable(),
  userId: z.uuid().nullable(),
  userName: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;

export const LedgerListQuerySchema = z.object({
  itemId: z.uuid().optional(),
  locationId: z.uuid().optional(),
  movementId: z.uuid().optional(),
  type: MovementTypeSchema.optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(500).optional(),
});
export type LedgerListQuery = z.infer<typeof LedgerListQuerySchema>;
export const LedgerListResponseSchema = listResponseSchema(LedgerEntrySchema);

// ---------------------------------------------------------------- commands

/** POST /inventory/adjustments: + adds stock, − removes it. Managers only. */
export const CreateAdjustmentSchema = z.object({
  locationId: z.uuid('Choose a bin'),
  itemId: z.uuid('Choose an item'),
  qtyDelta: z
    .number({ error: 'Enter a quantity' })
    .int('Whole units only')
    .min(-MAX_QTY)
    .max(MAX_QTY)
    .refine((n) => n !== 0, 'Must not be 0'),
  reason: AdjustmentReasonSchema,
  note: NoteSchema.default(null),
});
export type CreateAdjustment = z.infer<typeof CreateAdjustmentSchema>;

/** POST /inventory/moves: bin → bin, same warehouse. Operators and up. */
export const CreateMoveSchema = z
  .object({
    fromLocationId: z.uuid('Choose the source bin'),
    toLocationId: z.uuid('Choose the destination bin'),
    itemId: z.uuid('Choose an item'),
    qty: QuantitySchema,
    note: NoteSchema.default(null),
  })
  .refine((m) => m.fromLocationId !== m.toLocationId, {
    path: ['toLocationId'],
    message: 'Destination must differ from the source',
  });
export type CreateMove = z.infer<typeof CreateMoveSchema>;

/** Response of every stock-changing command: the movement and its ledger entries. */
export const MovementResultSchema = z.object({
  movementId: z.uuid(),
  type: MovementTypeSchema,
  entries: z.array(LedgerEntrySchema),
});
export type MovementResult = z.infer<typeof MovementResultSchema>;

// ---------------------------------------------------------------- reconciliation

/**
 * The safety net of ADR-0005: for every bin × item, SUM(ledger.qtyDelta) must equal the
 * balance's onHand. Any mismatch means a bug wrote one without the other.
 */
export const ReconcileReportSchema = z.object({
  checkedAt: z.iso.datetime({ offset: true }),
  balancesChecked: z.number().int(),
  ok: z.boolean(),
  mismatches: z.array(
    z.object({
      locationId: z.uuid(),
      locationCode: z.string().nullable(),
      itemId: z.uuid(),
      sku: z.string().nullable(),
      ledgerSum: z.number().int(),
      onHand: z.number().int(),
    }),
  ),
});
export type ReconcileReport = z.infer<typeof ReconcileReportSchema>;
