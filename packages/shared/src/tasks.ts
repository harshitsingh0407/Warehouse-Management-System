import { z } from 'zod';
import { VersionSchema } from './master-data.js';
import { BooleanQuerySchema, listResponseSchema } from './pagination.js';

/**
 * Work tasks (Phase 5 PUTAWAY, Phase 6 PICK, Phase 7 COUNT). A task is one instruction for an
 * operator: "move 9 × SKU-100 from DOCK-01 to A-01-02", "pick 2 × SKU-100 from A-01-02 to
 * STAGING" or "count bin A-01-02". The system creates them, operators claim and complete them,
 * and completing one posts the stock movement or records the count (ADR-0019).
 *
 *   OPEN ──claim──▶ IN_PROGRESS ──complete──▶ DONE
 *     └────────────── cancel ──────────────▶ CANCELLED
 */

export const TASK_TYPES = ['PUTAWAY', 'PICK', 'COUNT'] as const;
export const TaskTypeSchema = z.enum(TASK_TYPES);
export type TaskType = z.infer<typeof TaskTypeSchema>;

export const TASK_TYPE_LABELS: Readonly<Record<TaskType, string>> = {
  PUTAWAY: 'Put away',
  PICK: 'Pick',
  COUNT: 'Count',
};

export const TASK_STATUSES = ['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED'] as const;
export const TaskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TASK_STATUS_LABELS: Readonly<Record<TaskStatus, string>> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  DONE: 'Done',
  CANCELLED: 'Cancelled',
};

/**
 * Why the operator didn't use the suggested bin. Required whenever the scanned bin differs:
 * managers review overrides to fix home bins or spot shortcuts.
 */
export const OVERRIDE_REASONS = ['BIN_FULL', 'BIN_DAMAGED', 'BIN_BLOCKED', 'OTHER'] as const;
export const OverrideReasonSchema = z.enum(OVERRIDE_REASONS);
export type OverrideReason = z.infer<typeof OverrideReasonSchema>;

export const OVERRIDE_REASON_LABELS: Readonly<Record<OverrideReason, string>> = {
  BIN_FULL: 'Suggested bin is full',
  BIN_DAMAGED: 'Suggested bin is damaged',
  BIN_BLOCKED: 'Suggested bin is blocked',
  OTHER: 'Other (explain in the note)',
};

const IsoDateTime = z.iso.datetime({ offset: true });
const Ref = z.object({ id: z.uuid(), code: z.string() });

export const TaskSchema = z.object({
  id: z.uuid(),
  type: TaskTypeSchema,
  status: TaskStatusSchema,
  warehouse: Ref,
  /** Null for COUNT tasks: a count is about a bin, and the operator finds out what is in it. */
  itemId: z.uuid().nullable(),
  sku: z.string().nullable(),
  itemName: z.string().nullable(),
  qty: z.number().int().nullable(),
  /** PUTAWAY: the dock bin. PICK: the storage bin. COUNT: the bin to count. */
  fromLocation: Ref,
  /** PUTAWAY: the item's home bin (null = the operator chooses). PICK: the STAGING bin. */
  suggestedLocation: Ref.nullable(),
  toLocation: Ref.nullable(),
  overrideReason: OverrideReasonSchema.nullable(),
  note: z.string().nullable(),
  asn: Ref.nullable(),
  /** PICK tasks: the sales order they fulfil. */
  order: Ref.nullable(),
  /** COUNT tasks: the cycle count they belong to. */
  count: Ref.nullable(),
  assignedTo: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  movementId: z.uuid().nullable(),
  version: VersionSchema,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: IsoDateTime.nullable(),
});
export type Task = z.infer<typeof TaskSchema>;

export const TaskListQuerySchema = z.object({
  type: TaskTypeSchema.optional(),
  /** Omitted = OPEN and IN_PROGRESS (the work still to do). */
  status: TaskStatusSchema.optional(),
  asnId: z.uuid().optional(),
  orderId: z.uuid().optional(),
  countId: z.uuid().optional(),
  /** Only tasks assigned to the caller. */
  mine: BooleanQuerySchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(500).optional(),
});
export type TaskListQuery = z.infer<typeof TaskListQuerySchema>;
export const TaskListResponseSchema = listResponseSchema(TaskSchema);

/** POST /tasks/:id/complete for a PUTAWAY task. */
export const CompletePutawaySchema = z
  .object({
    toLocationId: z.uuid('Scan or choose the bin'),
    overrideReason: OverrideReasonSchema.nullable().default(null),
    note: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
      z.string().trim().max(500).nullable().default(null),
    ),
  })
  .refine((v) => v.overrideReason !== 'OTHER' || v.note !== null, {
    path: ['note'],
    message: 'Explain why in the note',
  });
export type CompletePutaway = z.infer<typeof CompletePutawaySchema>;

/**
 * POST /tasks/:id/complete for a PICK task. The operator scans the bin they are standing at and
 * the item in their hand; the API refuses a mismatch (WRONG_LOCATION / WRONG_ITEM), which is
 * what stops a wrong product from being shipped. The destination is the task's STAGING bin.
 */
export const CompletePickSchema = z.object({
  scannedLocationId: z.uuid('Scan the bin you are picking from'),
  scannedItemId: z.uuid('Scan the item'),
});
export type CompletePick = z.infer<typeof CompletePickSchema>;

/**
 * POST /tasks/next — "give me my next task". Returns the task the caller already has in
 * progress, otherwise claims the oldest OPEN one (FOR UPDATE SKIP LOCKED: twenty operators
 * pressing Next at once get twenty different tasks and never wait for each other).
 */
export const NextTaskSchema = z.object({ type: TaskTypeSchema.optional() });
export type NextTask = z.infer<typeof NextTaskSchema>;
export const NextTaskResponseSchema = z.object({ task: TaskSchema.nullable() });
export type NextTaskResponse = z.infer<typeof NextTaskResponseSchema>;

/**
 * GET /tasks/summary (Phase 8) — the operator home screen in one request: how much work of each
 * type the caller may do is waiting, and the task they already have in progress (if any).
 * Only types the caller may work are listed, in TASK_TYPES order, zeros included.
 */
export const TaskTypeSummarySchema = z.object({
  type: TaskTypeSchema,
  open: z.number().int().min(0),
  inProgress: z.number().int().min(0),
  /** In progress and assigned to the caller. */
  mine: z.number().int().min(0),
});
export type TaskTypeSummary = z.infer<typeof TaskTypeSummarySchema>;

export const TaskSummarySchema = z.object({
  types: z.array(TaskTypeSummarySchema),
  /** The caller's oldest task in progress: what "Next task" would hand back first. */
  myTask: TaskSchema.nullable(),
});
export type TaskSummary = z.infer<typeof TaskSummarySchema>;
