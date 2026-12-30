import { z } from 'zod';
import { MAX_QTY } from './inventory.js';
import { VersionSchema } from './master-data.js';
import { listResponseSchema } from './pagination.js';

/**
 * Cycle counts (Phase 7, ADR-0022): count a few bins, compare with the system, correct.
 *
 *   Count        — a manager's request "count these bins in MAIN" (CC-0001). One COUNT task per
 *                  bin goes into the normal task queue.
 *   Blind        — the operator sees only the bin: no item list, no quantities. They scan what
 *                  they find and type how many. Seeing the expected number makes people confirm it.
 *   Snapshot     — when a bin's count is submitted, the server records what it expected for every
 *                  item in that bin AT THAT MOMENT (same transaction). Variance = counted − expected.
 *   Review       — when every bin is counted, a manager sees expected / counted / variance and
 *                  either approves (one ADJUSTMENT per bin with a variance, reason COUNT_VARIANCE)
 *                  or orders a recount (a new blind task; the earlier attempt is kept as history).
 *   Stale        — if the bin's stock changed between counting and approval (a pick, a move…),
 *                  approval is refused (COUNT_STALE): the count no longer describes the bin.
 */

// ---------------------------------------------------------------- lifecycle

/**
 *   COUNTING ──all bins counted──▶ REVIEW ──approve──▶ CLOSED
 *      ▲                              │
 *      └──────────── recount ─────────┘
 *   COUNTING / REVIEW ── cancel ──▶ CANCELLED
 */
export const COUNT_STATUSES = ['COUNTING', 'REVIEW', 'CLOSED', 'CANCELLED'] as const;
export const CountStatusSchema = z.enum(COUNT_STATUSES);
export type CountStatus = z.infer<typeof CountStatusSchema>;

export const COUNT_STATUS_LABELS: Readonly<Record<CountStatus, string>> = {
  COUNTING: 'Counting',
  REVIEW: 'In review',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
};

export const COUNT_TRANSITIONS: Readonly<Record<CountStatus, readonly CountStatus[]>> = {
  COUNTING: ['REVIEW', 'CANCELLED'],
  REVIEW: ['COUNTING', 'CLOSED', 'CANCELLED'],
  CLOSED: [],
  CANCELLED: [],
};

export function canCountTransition(from: CountStatus, to: CountStatus): boolean {
  return COUNT_TRANSITIONS[from].includes(to);
}

/** COUNTED: waiting for review. APPROVED: variance posted. SUPERSEDED: replaced by a recount. */
export const COUNT_LINE_STATUSES = ['COUNTED', 'APPROVED', 'SUPERSEDED'] as const;
export const CountLineStatusSchema = z.enum(COUNT_LINE_STATUSES);
export type CountLineStatus = z.infer<typeof CountLineStatusSchema>;

/** Where a bin stands inside its count (derived from its latest task and lines). */
export const COUNT_BIN_STATUSES = ['PENDING', 'COUNTED', 'APPROVED', 'CANCELLED'] as const;
export const CountBinStatusSchema = z.enum(COUNT_BIN_STATUSES);
export type CountBinStatus = z.infer<typeof CountBinStatusSchema>;

/**
 * "Recount suggested" rule (advice for the manager, never automatic): a variance of 5 units or
 * more, or more than 10 % of what was expected. Anything found where nothing was expected is
 * suggested too. Shared so the review screen and the API agree.
 */
export const RECOUNT_MIN_UNITS = 5;
export const RECOUNT_MIN_RATIO = 0.1;
export function recountSuggested(expected: number, counted: number): boolean {
  const variance = counted - expected;
  if (variance === 0) return false;
  if (expected === 0) return true;
  return (
    Math.abs(variance) >= RECOUNT_MIN_UNITS || Math.abs(variance) / expected > RECOUNT_MIN_RATIO
  );
}

// ---------------------------------------------------------------- read models

const IsoDateTime = z.iso.datetime({ offset: true });
const Ref = z.object({ id: z.uuid(), code: z.string() });

/**
 * One item in one bin, one attempt. `expectedQty`, `variance` and `recountSuggested` are null
 * for callers without `counts:approve`: the counter (and viewers) never see what the system
 * expected, so the count stays blind even if they open the count page.
 */
export const CountLineSchema = z.object({
  id: z.uuid(),
  attempt: z.number().int(),
  itemId: z.uuid(),
  sku: z.string(),
  itemName: z.string(),
  countedQty: z.number().int(),
  expectedQty: z.number().int().nullable(),
  variance: z.number().int().nullable(),
  recountSuggested: z.boolean().nullable(),
  status: CountLineStatusSchema,
  /** The ADJUSTMENT posted on approval (null when there was no variance). */
  movementId: z.uuid().nullable(),
});
export type CountLine = z.infer<typeof CountLineSchema>;

export const CountBinSchema = z.object({
  location: Ref,
  status: CountBinStatusSchema,
  /** 1 for the first count, 2 after one recount, … */
  attempt: z.number().int(),
  taskId: z.uuid(),
  countedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  countedAt: IsoDateTime.nullable(),
  /** Current attempt first; earlier (SUPERSEDED) attempts after it. */
  lines: z.array(CountLineSchema),
});
export type CountBin = z.infer<typeof CountBinSchema>;

export const CountSummarySchema = z.object({
  id: z.uuid(),
  countNumber: z.string(),
  status: CountStatusSchema,
  warehouse: Ref,
  binCount: z.number().int(),
  countedBins: z.number().int(),
  createdBy: z.string().nullable(),
  version: VersionSchema,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type CountSummary = z.infer<typeof CountSummarySchema>;

export const CountSchema = CountSummarySchema.extend({
  notes: z.string().nullable(),
  reviewAt: IsoDateTime.nullable(),
  closedAt: IsoDateTime.nullable(),
  cancelledAt: IsoDateTime.nullable(),
  approvedBy: z.string().nullable(),
  /** False when this caller gets blind lines (no expected / variance). */
  expectedVisible: z.boolean(),
  bins: z.array(CountBinSchema),
});
export type Count = z.infer<typeof CountSchema>;

export const CountListQuerySchema = z.object({
  /** Count number (contains, case-insensitive). */
  q: z.string().trim().max(100).optional(),
  status: CountStatusSchema.optional(),
  warehouseId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(500).optional(),
});
export type CountListQuery = z.infer<typeof CountListQuerySchema>;
export const CountListResponseSchema = listResponseSchema(CountSummarySchema);

// ---------------------------------------------------------------- commands

export const MAX_COUNT_BINS = 100;

const BinListSchema = z
  .array(z.uuid('Choose a bin'))
  .min(1, 'Choose at least one bin')
  .max(MAX_COUNT_BINS, `At most ${MAX_COUNT_BINS} bins per count`)
  .superRefine((ids, ctx) => {
    const seen = new Set<string>();
    ids.forEach((id, i) => {
      if (seen.has(id)) ctx.addIssue({ code: 'custom', path: [i], message: 'Bin listed twice' });
      seen.add(id);
    });
  });

/** POST /counts — managers. The number (CC-0001…) is generated. */
export const CreateCountSchema = z.object({
  warehouseId: z.uuid('Choose a warehouse'),
  locationIds: BinListSchema,
  notes: z
    .preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
      z.string().trim().max(1000).nullable(),
    )
    .default(null),
});
export type CreateCount = z.infer<typeof CreateCountSchema>;

/** POST /counts/:id/recount — REVIEW → COUNTING for the chosen bins. */
export const RecountSchema = z.object({
  version: VersionSchema,
  locationIds: BinListSchema,
});
export type Recount = z.infer<typeof RecountSchema>;

/** Counted quantity: 0 is allowed (counted, and none there). */
export const CountedQtySchema = z
  .number({ error: 'Enter a quantity' })
  .int('Whole units only')
  .min(0, 'Cannot be negative')
  .max(MAX_QTY, `At most ${MAX_QTY.toLocaleString('en')}`);

/**
 * POST /tasks/:id/complete for a COUNT task. The operator scans the bin (must be the task's bin:
 * WRONG_LOCATION otherwise) and lists what they found. An empty list means "the bin is empty".
 * Expected items that aren't listed are recorded as counted 0.
 */
export const CompleteCountSchema = z.object({
  scannedLocationId: z.uuid('Scan the bin you are counting'),
  lines: z
    .array(z.object({ itemId: z.uuid('Scan the item'), countedQty: CountedQtySchema }))
    .max(200, 'At most 200 items per bin')
    .superRefine((lines, ctx) => {
      const seen = new Set<string>();
      lines.forEach((l, i) => {
        if (seen.has(l.itemId)) {
          ctx.addIssue({
            code: 'custom',
            path: [i, 'itemId'],
            message: 'This item is already in the list',
          });
        }
        seen.add(l.itemId);
      });
    }),
});
export type CompleteCount = z.infer<typeof CompleteCountSchema>;
