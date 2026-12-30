import { sql, type SQL } from 'drizzle-orm';
import type { TaskType } from '@wms/shared';
import type { DbExecutor } from '../../db/client.js';

/**
 * Dashboard read model (Phase 9, ADR-0026): one AGGREGATE query per screen section.
 *
 * These are reporting queries, so they are written as plain SQL (drizzle's `sql` template:
 * values are still sent as bind parameters, never pasted into the text). Three techniques do
 * most of the work, all explained in handbook 03 §17:
 *
 *   count(*) FILTER (WHERE …)    several counters from ONE scan instead of one query each
 *   coalesce(sum(…), 0)          an empty table sums to NULL; the screen wants 0
 *   x AT TIME ZONE 'Asia/Kolkata' "which calendar day was this in the warehouse?"
 *
 * Every query filters by org_id first (tenant isolation, ADR-0006) and by warehouse.
 * The ledger has no warehouse column, so ledger queries join locations to find the warehouse;
 * at scale a warehouse_id column (or a daily rollup table) removes that join (handbook 11).
 */

async function rows<T>(exec: DbExecutor, query: SQL): Promise<T[]> {
  const result = await exec.execute<Record<string, unknown>>(query);
  return result.rows as T[];
}

async function one<T>(exec: DbExecutor, query: SQL): Promise<T> {
  const [row] = await rows<T>(exec, query);
  if (!row) throw new Error('dashboard: aggregate query returned no row');
  return row;
}

// ------------------------------------------------------------------ warehouses + time windows

export interface WarehouseRow {
  id: string;
  code: string;
  name: string;
  timezone: string;
  isActive: boolean;
}

/** Every warehouse of the tenant (active first, by code): the picker and the lookup. */
export function listWarehouses(exec: DbExecutor, orgId: string): Promise<WarehouseRow[]> {
  return rows<WarehouseRow>(
    exec,
    sql`SELECT id, code, name, timezone, is_active AS "isActive"
        FROM warehouses
        WHERE org_id = ${orgId}
        ORDER BY is_active DESC, code`,
  );
}

export interface DayWindows {
  /** Today in the warehouse's time zone, YYYY-MM-DD. */
  today: string;
  /** Local midnight today, as an absolute instant. */
  todayStart: Date;
  movementStart: Date;
  damageStart: Date;
  accuracyStart: Date;
  /** now − stale hours: an OPEN task created before this is "waiting too long". */
  staleBefore: Date;
}

/**
 * The time windows of one snapshot, computed BY POSTGRES from `now` and the warehouse time zone:
 *
 *   now AT TIME ZONE tz           → the wall-clock time in the warehouse (timestamp, no zone)
 *   ::date                        → its calendar day
 *   (day − n)::timestamp AT TIME ZONE tz → that local midnight as an absolute instant again
 *
 * Doing it in the database (not in JavaScript) uses PostgreSQL's time-zone rules, which also
 * handle daylight-saving changes, and keeps "today" identical in every query of the snapshot.
 */
export function dayWindows(
  exec: DbExecutor,
  now: Date,
  timezone: string,
  days: { movement: number; damage: number; accuracy: number; staleHours: number },
): Promise<DayWindows> {
  return one<DayWindows>(
    exec,
    sql`SELECT to_char(d, 'YYYY-MM-DD') AS "today",
               (d::timestamp AT TIME ZONE ${timezone}) AS "todayStart",
               ((d - ${days.movement - 1}::int)::timestamp AT TIME ZONE ${timezone}) AS "movementStart",
               ((d - ${days.damage - 1}::int)::timestamp AT TIME ZONE ${timezone}) AS "damageStart",
               ((d - ${days.accuracy - 1}::int)::timestamp AT TIME ZONE ${timezone}) AS "accuracyStart",
               (${now}::timestamptz - make_interval(hours => ${days.staleHours}::int)) AS "staleBefore"
        FROM (SELECT (${now}::timestamptz AT TIME ZONE ${timezone})::date AS d) AS local`,
  );
}

// ------------------------------------------------------------------ stock (inventory:read)

export interface StockRow {
  unitsOnHand: number;
  unitsAllocated: number;
  skusInStock: number;
  quarantineUnits: number;
  storageBinsUsed: number;
  storageBinsTotal: number;
}

export function stockSummary(
  exec: DbExecutor,
  orgId: string,
  warehouseId: string,
): Promise<StockRow> {
  return one<StockRow>(exec, stockSummaryQuery(orgId, warehouseId));
}

/** The query itself, exported so the volume script can EXPLAIN it (pnpm db:seed:volume). */
export function stockSummaryQuery(orgId: string, warehouseId: string): SQL {
  return sql`SELECT
          coalesce(sum(b.on_hand), 0)::int                                        AS "unitsOnHand",
          coalesce(sum(b.allocated), 0)::int                                      AS "unitsAllocated",
          (count(DISTINCT b.item_id) FILTER (WHERE b.on_hand > 0))::int           AS "skusInStock",
          coalesce(sum(b.on_hand) FILTER (WHERE l.type = 'QUARANTINE'), 0)::int   AS "quarantineUnits",
          (SELECT (count(*) FILTER (WHERE EXISTS (
                    SELECT 1 FROM inventory_balances x
                    WHERE x.org_id = s.org_id AND x.location_id = s.id AND x.on_hand > 0)))::int
             FROM locations s
             WHERE s.org_id = ${orgId} AND s.warehouse_id = ${warehouseId}
               AND s.kind = 'BIN' AND s.type = 'STORAGE' AND s.is_active)        AS "storageBinsUsed",
          (SELECT count(*)::int
             FROM locations s
             WHERE s.org_id = ${orgId} AND s.warehouse_id = ${warehouseId}
               AND s.kind = 'BIN' AND s.type = 'STORAGE' AND s.is_active)        AS "storageBinsTotal"
        FROM inventory_balances b
        JOIN locations l ON l.org_id = b.org_id AND l.id = b.location_id
        WHERE b.org_id = ${orgId} AND l.warehouse_id = ${warehouseId}`;
}

/** The quarantine bin holding most units (for a direct link), or none. */
export async function topQuarantineBin(
  exec: DbExecutor,
  orgId: string,
  warehouseId: string,
): Promise<{ id: string; code: string } | null> {
  const [row] = await rows<{ id: string; code: string }>(
    exec,
    sql`SELECT l.id, l.code
        FROM inventory_balances b
        JOIN locations l ON l.org_id = b.org_id AND l.id = b.location_id
        WHERE b.org_id = ${orgId} AND l.warehouse_id = ${warehouseId} AND l.type = 'QUARANTINE'
        GROUP BY l.id, l.code
        HAVING sum(b.on_hand) > 0
        ORDER BY sum(b.on_hand) DESC, l.code
        LIMIT 1`,
  );
  return row ?? null;
}

// ------------------------------------------------------------------ accuracy (counts:read)

export interface AccuracyRow {
  binsCounted: number;
  binsWithVariance: number;
  unitsAdjustedNet: number;
  unitsAdjustedAbs: number;
  countsInReview: number;
}

/**
 * Bin counts of CLOSED counts in the window. A "bin count" is a (count, bin) pair with a DONE
 * COUNT task: an empty bin counted as empty has no count lines at all, so the tasks (not the
 * lines) say which bins were counted. A bin has a variance when one of its APPROVED lines
 * differs from what was expected (recounts: older lines are SUPERSEDED, only the final ones are
 * APPROVED, so a recount that fixed the number counts as exact).
 */
export function accuracySummary(
  exec: DbExecutor,
  orgId: string,
  warehouseId: string,
  since: Date,
): Promise<AccuracyRow> {
  return one<AccuracyRow>(
    exec,
    sql`WITH closed AS (
          SELECT id FROM counts
          WHERE org_id = ${orgId} AND warehouse_id = ${warehouseId}
            AND status = 'CLOSED' AND closed_at >= ${since}
        ),
        bins AS (
          SELECT DISTINCT t.count_id, t.from_location_id
          FROM tasks t JOIN closed c ON c.id = t.count_id
          WHERE t.org_id = ${orgId} AND t.type = 'COUNT' AND t.status = 'DONE'
        ),
        variance AS (
          SELECT cl.count_id, cl.location_id,
                 sum(cl.counted_qty - cl.expected_qty)      AS net,
                 sum(abs(cl.counted_qty - cl.expected_qty)) AS abs,
                 bool_or(cl.counted_qty <> cl.expected_qty) AS has_variance
          FROM count_lines cl JOIN closed c ON c.id = cl.count_id
          WHERE cl.org_id = ${orgId} AND cl.status = 'APPROVED'
          GROUP BY cl.count_id, cl.location_id
        )
        SELECT
          (SELECT count(*) FROM bins)::int                                   AS "binsCounted",
          (SELECT count(*) FROM variance WHERE has_variance)::int           AS "binsWithVariance",
          coalesce((SELECT sum(net) FROM variance), 0)::int                  AS "unitsAdjustedNet",
          coalesce((SELECT sum(abs) FROM variance), 0)::int                  AS "unitsAdjustedAbs",
          (SELECT count(*) FROM counts
             WHERE org_id = ${orgId} AND warehouse_id = ${warehouseId}
               AND status = 'REVIEW')::int                                   AS "countsInReview"`,
  );
}

// ------------------------------------------------------------------ open work (task read perms)

export interface WorkRow {
  type: TaskType;
  open: number;
  inProgress: number;
  oldestOpenAt: Date | null;
  staleOpen: number;
}

export function workSummary(
  exec: DbExecutor,
  orgId: string,
  warehouseId: string,
  types: readonly TaskType[],
  staleBefore: Date,
): Promise<WorkRow[]> {
  return rows<WorkRow>(
    exec,
    sql`SELECT type,
               (count(*) FILTER (WHERE status = 'OPEN'))::int                              AS "open",
               (count(*) FILTER (WHERE status = 'IN_PROGRESS'))::int                       AS "inProgress",
               min(created_at) FILTER (WHERE status = 'OPEN')                              AS "oldestOpenAt",
               (count(*) FILTER (WHERE status = 'OPEN' AND created_at < ${staleBefore}))::int AS "staleOpen"
        FROM tasks
        WHERE org_id = ${orgId} AND warehouse_id = ${warehouseId}
          AND status IN ('OPEN', 'IN_PROGRESS')
          AND type IN (${sql.join(
            types.map((t) => sql`${t}`),
            sql`, `,
          )})
        GROUP BY type`,
  );
}

// ------------------------------------------------------------------ inbound (inbound:read)

export interface InboundRow {
  statuses: Array<{ status: string; count: number }>;
  expectedToday: number;
  unitsReceivedToday: number;
  damagedUnits: number;
}

export async function inboundSummary(
  exec: DbExecutor,
  orgId: string,
  warehouseId: string,
  w: Pick<DayWindows, 'today' | 'todayStart' | 'damageStart'>,
): Promise<InboundRow> {
  const statuses = await rows<{ status: string; count: number }>(
    exec,
    sql`SELECT status, count(*)::int AS count
        FROM asns
        WHERE org_id = ${orgId} AND warehouse_id = ${warehouseId}
          AND status IN ('OPEN', 'ARRIVED', 'RECEIVING', 'RECEIVED')
        GROUP BY status`,
  );
  const totals = await one<Omit<InboundRow, 'statuses'>>(
    exec,
    sql`SELECT
          (SELECT count(*) FROM asns
             WHERE org_id = ${orgId} AND warehouse_id = ${warehouseId}
               AND status = 'OPEN' AND expected_date = ${w.today}::date)::int     AS "expectedToday",
          coalesce(sum(r.qty) FILTER (WHERE r.created_at >= ${w.todayStart}), 0)::int AS "unitsReceivedToday",
          coalesce(sum(r.qty) FILTER (WHERE r.condition = 'DAMAGED'), 0)::int       AS "damagedUnits"
        FROM receipt_lines r
        JOIN asns a ON a.org_id = r.org_id AND a.id = r.asn_id
        WHERE r.org_id = ${orgId} AND a.warehouse_id = ${warehouseId}
          AND r.voided_at IS NULL AND r.created_at >= ${w.damageStart}`,
  );
  return { statuses, ...totals };
}

// ------------------------------------------------------------------ outbound (outbound:read)

export interface OutboundRow {
  statuses: Array<{ status: string; count: number }>;
  ordersShippedToday: number;
  unitsShippedToday: number;
  dueOrLate: number;
}

export async function outboundSummary(
  exec: DbExecutor,
  orgId: string,
  warehouseId: string,
  w: Pick<DayWindows, 'today' | 'todayStart'>,
): Promise<OutboundRow> {
  const statuses = await rows<{ status: string; count: number }>(
    exec,
    sql`SELECT status, count(*)::int AS count
        FROM orders
        WHERE org_id = ${orgId} AND warehouse_id = ${warehouseId}
          AND status NOT IN ('SHIPPED', 'CANCELLED')
        GROUP BY status`,
  );
  const totals = await one<Omit<OutboundRow, 'statuses'>>(
    exec,
    sql`SELECT
          (SELECT count(*) FROM orders
             WHERE org_id = ${orgId} AND warehouse_id = ${warehouseId}
               AND status = 'SHIPPED' AND shipped_at >= ${w.todayStart})::int     AS "ordersShippedToday",
          (SELECT count(*) FROM orders
             WHERE org_id = ${orgId} AND warehouse_id = ${warehouseId}
               AND status NOT IN ('SHIPPED', 'CANCELLED')
               AND ship_by <= ${w.today}::date)::int                             AS "dueOrLate",
          (SELECT coalesce(sum(-t.qty_delta), 0)
             FROM inventory_transactions t
             JOIN locations l ON l.org_id = t.org_id AND l.id = t.location_id
             WHERE t.org_id = ${orgId} AND l.warehouse_id = ${warehouseId}
               AND t.type = 'SHIP' AND t.created_at >= ${w.todayStart})::int     AS "unitsShippedToday"`,
  );
  return { statuses, ...totals };
}

// ------------------------------------------------------------------ movements (inventory:read)

export interface MovementDayRow {
  day: string;
  type: string;
  units: number;
}

/**
 * Units per local day and movement type since `since`. A MOVE or PICK has two ledger rows
 * (−n out of one bin, +n into another): only the incoming leg is counted, so 5 units moved
 * show as 5, not 10. RECEIPT, SHIP and ADJUSTMENT have one leg; its size counts either sign.
 * Uses the (org_id, created_at) ledger index: only the rows of the window are read.
 */
export function movementsByDay(
  exec: DbExecutor,
  orgId: string,
  warehouseId: string,
  timezone: string,
  since: Date,
): Promise<MovementDayRow[]> {
  return rows<MovementDayRow>(exec, movementsByDayQuery(orgId, warehouseId, timezone, since));
}

/** The query itself, exported so the volume script can EXPLAIN it (pnpm db:seed:volume). */
export function movementsByDayQuery(
  orgId: string,
  warehouseId: string,
  timezone: string,
  since: Date,
): SQL {
  return sql`SELECT to_char((t.created_at AT TIME ZONE ${timezone})::date, 'YYYY-MM-DD') AS day,
                    t.type,
                    sum(CASE WHEN t.type IN ('MOVE', 'PICK') THEN greatest(t.qty_delta, 0)
                             ELSE abs(t.qty_delta) END)::int AS units
             FROM inventory_transactions t
             JOIN locations l ON l.org_id = t.org_id AND l.id = t.location_id
             WHERE t.org_id = ${orgId} AND l.warehouse_id = ${warehouseId}
               AND t.created_at >= ${since}
             GROUP BY 1, 2`;
}
