import { z } from 'zod';
import { AsnStatusSchema } from './inbound.js';
import { OrderStatusSchema } from './outbound.js';
import { TaskTypeSchema } from './tasks.js';

/**
 * GET /dashboard (Phase 9, ADR-0026): the manager's landing page in ONE request.
 *
 * "Screen-shaped" read model: the response is shaped like the screen, not like the tables.
 * The server computes every number in one read-only snapshot (REPEATABLE READ), so the tiles
 * agree with each other even while operators keep working.
 *
 * Each section is present only when the caller may read that area (inventory, inbound,
 * outbound, counts, tasks); the API leaves it out, the screen doesn't merely hide it.
 * "Today" is the calendar day in the selected WAREHOUSE's time zone, not the server's or the
 * browser's: a warehouse in Mumbai and one in Chicago each get their own midnight.
 */

/** Days shown in the movements chart (today included). */
export const DASHBOARD_MOVEMENT_DAYS = 14;
/** Window for inventory accuracy (closed counts, today included). */
export const DASHBOARD_ACCURACY_DAYS = 30;
/** Window for "damaged units received". */
export const DASHBOARD_DAMAGE_DAYS = 7;
/** An open task waiting longer than this is listed under "Needs attention". */
export const DASHBOARD_STALE_TASK_HOURS = 4;

const IsoDateTime = z.iso.datetime({ offset: true });
const IsoDate = z.iso.date();
const Count = z.number().int().min(0);

export const DashboardQuerySchema = z.object({
  /** Omitted = the first active warehouse (by code). */
  warehouseId: z.uuid().optional(),
});
export type DashboardQuery = z.infer<typeof DashboardQuerySchema>;

export const DashboardWarehouseSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  timezone: z.string(),
});
export type DashboardWarehouse = z.infer<typeof DashboardWarehouseSchema>;

/** inventory:read — what is in the building now. */
export const DashboardStockSchema = z.object({
  unitsOnHand: Count,
  /** Reserved for orders (on hand includes these). */
  unitsAllocated: Count,
  /** Distinct items with stock > 0. */
  skusInStock: Count,
  /** Active STORAGE bins holding stock / all active STORAGE bins: occupancy. */
  storageBinsUsed: Count,
  storageBinsTotal: Count,
  /** Units sitting in QUARANTINE bins (damaged / on hold): someone must decide what to do. */
  quarantineUnits: Count,
  /** The quarantine bin with most stock, so the attention list can link straight to it. */
  quarantineBin: z.object({ id: z.uuid(), code: z.string() }).nullable(),
});
export type DashboardStock = z.infer<typeof DashboardStockSchema>;

/**
 * counts:read — inventory accuracy from CLOSED counts in the window.
 * accuracy = bins counted with no variance ÷ bins counted (handbook 07 §6). A bin counted twice
 * in two different counts counts twice: each is one "bin count".
 */
export const DashboardAccuracySchema = z.object({
  windowDays: z.number().int().positive(),
  binsCounted: Count,
  binsExact: Count,
  /** 0–100, one decimal; null when nothing was counted in the window. */
  accuracyPct: z.number().min(0).max(100).nullable(),
  /** Counts waiting for a manager's approval. */
  countsInReview: Count,
  /**
   * Units adjusted by approvals in the window: net (found − lost) and absolute (total error).
   * Null for callers without counts:approve, as for expected quantities in Phase 7.
   */
  unitsAdjustedNet: z.number().int().nullable(),
  unitsAdjustedAbs: Count.nullable(),
});
export type DashboardAccuracy = z.infer<typeof DashboardAccuracySchema>;

/** Task types the caller may read: PUTAWAY (inbound:read), PICK (outbound:read), COUNT (counts:read). */
export const DashboardWorkTypeSchema = z.object({
  type: TaskTypeSchema,
  open: Count,
  inProgress: Count,
  /** Creation time of the oldest OPEN task: the screen shows "waiting 2 h". */
  oldestOpenAt: IsoDateTime.nullable(),
  /** OPEN for longer than DASHBOARD_STALE_TASK_HOURS. */
  staleOpen: Count,
});
export const DashboardWorkSchema = z.object({ types: z.array(DashboardWorkTypeSchema) });
export type DashboardWorkType = z.infer<typeof DashboardWorkTypeSchema>;
export type DashboardWork = z.infer<typeof DashboardWorkSchema>;

const statusCount = <T extends z.ZodType>(status: T) => z.object({ status, count: Count });

/** inbound:read */
export const DashboardInboundSchema = z.object({
  /** Open ASN statuses (OPEN, ARRIVED, RECEIVING, RECEIVED), zeros included, in that order. */
  byStatus: z.array(statusCount(AsnStatusSchema)),
  /** OPEN ASNs whose expected date is today. */
  expectedToday: Count,
  /** Units received today (not voided). */
  unitsReceivedToday: Count,
  /** Units received as DAMAGED in the last DASHBOARD_DAMAGE_DAYS days (not voided). */
  damagedUnits: Count,
});
export type DashboardInbound = z.infer<typeof DashboardInboundSchema>;

/** outbound:read */
export const DashboardOutboundSchema = z.object({
  /** Orders not yet shipped or cancelled, per status, zeros included, in lifecycle order. */
  byStatus: z.array(statusCount(OrderStatusSchema)),
  ordersShippedToday: Count,
  unitsShippedToday: Count,
  /** Not shipped, not cancelled, ship-by date today or earlier. */
  dueOrLate: Count,
});
export type DashboardOutbound = z.infer<typeof DashboardOutboundSchema>;

/**
 * inventory:read — units moved per day and movement type, oldest day first, zeros included.
 * "Units" counts each unit once: the incoming leg of a MOVE / PICK, the size of a RECEIPT, SHIP
 * or ADJUSTMENT (either sign).
 */
export const DashboardMovementDaySchema = z.object({
  date: IsoDate,
  RECEIPT: Count,
  MOVE: Count,
  PICK: Count,
  SHIP: Count,
  ADJUSTMENT: Count,
});
export type DashboardMovementDay = z.infer<typeof DashboardMovementDaySchema>;

export const DashboardSchema = z.object({
  /** Server time of the snapshot: "updated 12 s ago", and the base for "waiting 2 h". */
  generatedAt: IsoDateTime,
  /** Active warehouses for the picker. */
  warehouses: z.array(DashboardWarehouseSchema),
  /** The warehouse every number is about; null when the organization has none yet. */
  warehouse: DashboardWarehouseSchema.nullable(),
  /** Today in the warehouse's time zone (YYYY-MM-DD); null without a warehouse. */
  today: IsoDate.nullable(),
  stock: DashboardStockSchema.optional(),
  accuracy: DashboardAccuracySchema.optional(),
  work: DashboardWorkSchema.optional(),
  inbound: DashboardInboundSchema.optional(),
  outbound: DashboardOutboundSchema.optional(),
  movements: z.array(DashboardMovementDaySchema).optional(),
});
export type Dashboard = z.infer<typeof DashboardSchema>;
