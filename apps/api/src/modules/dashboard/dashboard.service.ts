import {
  ASN_STATUSES,
  DASHBOARD_ACCURACY_DAYS,
  DASHBOARD_DAMAGE_DAYS,
  DASHBOARD_MOVEMENT_DAYS,
  DASHBOARD_STALE_TASK_HOURS,
  MOVEMENT_TYPES,
  ORDER_STATUSES,
  Permission,
  TASK_TYPES,
  type AsnStatus,
  type Dashboard,
  type DashboardMovementDay,
  type DashboardQuery,
  type OrderStatus,
  type TaskType,
} from '@wms/shared';
import type { Db, Tx } from '../../db/client.js';
import { iso, notFound, tenantOf } from '../../lib/guards.js';
import type { RequestContext } from '../../lib/request-context.js';
import {
  accuracySummary,
  dayWindows,
  inboundSummary,
  listWarehouses,
  movementsByDay,
  outboundSummary,
  stockSummary,
  topQuarantineBin,
  workSummary,
  type DayWindows,
  type MovementDayRow,
} from './dashboard.repository.js';

/**
 * The manager dashboard (Phase 9, ADR-0026).
 *
 *   1. Which sections may this caller see?  (permissions, decided here — not in the browser)
 *   2. Which warehouse?                     (asked for, else the first active one)
 *   3. One READ ONLY, REPEATABLE READ transaction: every query sees the same instant, so
 *      "allocated" on one tile and "orders picking" on another can't disagree because a pick
 *      landed between two queries.
 *   4. Time windows from `now` + the warehouse's time zone, computed once (dayWindows).
 *   5. One aggregate query per visible section; zeros filled in so the screen never guesses.
 */
export interface DashboardService {
  summary(ctx: RequestContext, query: DashboardQuery): Promise<Dashboard>;
}

/** Which task type needs which read permission (the Tasks page uses the same rule). */
const TASK_READ_PERMISSION: Record<TaskType, Permission> = {
  PUTAWAY: Permission.INBOUND_READ,
  PICK: Permission.OUTBOUND_READ,
  COUNT: Permission.COUNTS_READ,
};

/** ASN statuses that are still "in the pipeline" (in lifecycle order). */
const OPEN_ASN_STATUSES: readonly AsnStatus[] = ASN_STATUSES.filter(
  (s) => s !== 'CLOSED' && s !== 'CANCELLED',
);
/** Order statuses not yet shipped or cancelled (in lifecycle order). */
const OPEN_ORDER_STATUSES: readonly OrderStatus[] = ORDER_STATUSES.filter(
  (s) => s !== 'SHIPPED' && s !== 'CANCELLED',
);

export interface DashboardSections {
  stock: boolean;
  movements: boolean;
  accuracy: boolean;
  accuracyUnits: boolean;
  inbound: boolean;
  outbound: boolean;
  taskTypes: TaskType[];
}

/** Pure: the sections a set of permissions unlocks (unit-tested without a database). */
export function visibleSections(permissions: readonly string[]): DashboardSections {
  const can = (p: Permission) => permissions.includes(p);
  return {
    stock: can(Permission.INVENTORY_READ),
    movements: can(Permission.INVENTORY_READ),
    accuracy: can(Permission.COUNTS_READ),
    accuracyUnits: can(Permission.COUNTS_APPROVE),
    inbound: can(Permission.INBOUND_READ),
    outbound: can(Permission.OUTBOUND_READ),
    taskTypes: TASK_TYPES.filter((t) => can(TASK_READ_PERMISSION[t])),
  };
}

/** Pure: fill every day of the window (oldest first) and every movement type with zeros. */
export function fillMovementDays(
  today: string,
  days: number,
  rows: MovementDayRow[],
): DashboardMovementDay[] {
  const byDay = new Map<string, DashboardMovementDay>();
  const end = new Date(`${today}T00:00:00Z`);
  const result: DashboardMovementDay[] = [];
  for (let i = days - 1; i >= 0; i--) {
    // Calendar arithmetic on a UTC date: no time zone can shift the day here.
    const date = new Date(end.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    const day: DashboardMovementDay = {
      date,
      RECEIPT: 0,
      MOVE: 0,
      PICK: 0,
      SHIP: 0,
      ADJUSTMENT: 0,
    };
    byDay.set(date, day);
    result.push(day);
  }
  for (const row of rows) {
    const day = byDay.get(row.day);
    if (day && (MOVEMENT_TYPES as readonly string[]).includes(row.type)) {
      day[row.type as (typeof MOVEMENT_TYPES)[number]] += row.units;
    }
  }
  return result;
}

/** Pure: one decimal, null when nothing was counted. */
export function accuracyPercent(binsCounted: number, binsExact: number): number | null {
  if (binsCounted === 0) return null;
  return Math.round((binsExact / binsCounted) * 1000) / 10;
}

function statusCounts<S extends string>(
  order: readonly S[],
  rows: Array<{ status: string; count: number }>,
): Array<{ status: S; count: number }> {
  const found = new Map(rows.map((r) => [r.status, r.count]));
  return order.map((status) => ({ status, count: found.get(status) ?? 0 }));
}

export function createDashboardService(
  db: Db,
  now: () => Date = () => new Date(),
): DashboardService {
  async function build(
    tx: Tx,
    ctx: RequestContext,
    query: DashboardQuery,
    sections: DashboardSections,
  ): Promise<Dashboard> {
    const { orgId } = tenantOf(ctx);
    const at = now();
    const all = await listWarehouses(tx, orgId);
    const warehouses = all
      .filter((w) => w.isActive)
      .map(({ id, code, name, timezone }) => ({ id, code, name, timezone }));

    let chosen = warehouses[0];
    if (query.warehouseId) {
      const match = all.find((w) => w.id === query.warehouseId);
      // Another tenant's id gives the same 404 as a made-up one (ids can't be probed).
      if (!match) throw notFound('Warehouse');
      const { id, code, name, timezone } = match;
      chosen = { id, code, name, timezone };
    }

    const base: Dashboard = {
      generatedAt: iso(at),
      warehouses,
      warehouse: chosen ?? null,
      today: null,
    };
    if (!chosen) return base; // a brand-new organization: nothing to measure yet

    const wh = chosen.id;
    const w: DayWindows = await dayWindows(tx, at, chosen.timezone, {
      movement: DASHBOARD_MOVEMENT_DAYS,
      damage: DASHBOARD_DAMAGE_DAYS,
      accuracy: DASHBOARD_ACCURACY_DAYS,
      staleHours: DASHBOARD_STALE_TASK_HOURS,
    });
    const result: Dashboard = { ...base, today: w.today };

    // One query after another on the same connection: a transaction is one connection, and
    // a connection runs one statement at a time. They are fast (indexed aggregates); the
    // snapshot, not parallelism, is what matters here.
    if (sections.stock) {
      const s = await stockSummary(tx, orgId, wh);
      result.stock = {
        ...s,
        quarantineBin: s.quarantineUnits > 0 ? await topQuarantineBin(tx, orgId, wh) : null,
      };
    }
    if (sections.accuracy) {
      const a = await accuracySummary(tx, orgId, wh, w.accuracyStart);
      const binsExact = Math.max(0, a.binsCounted - a.binsWithVariance);
      result.accuracy = {
        windowDays: DASHBOARD_ACCURACY_DAYS,
        binsCounted: a.binsCounted,
        binsExact,
        accuracyPct: accuracyPercent(a.binsCounted, binsExact),
        countsInReview: a.countsInReview,
        unitsAdjustedNet: sections.accuracyUnits ? a.unitsAdjustedNet : null,
        unitsAdjustedAbs: sections.accuracyUnits ? a.unitsAdjustedAbs : null,
      };
    }
    if (sections.taskTypes.length > 0) {
      const found = new Map(
        (await workSummary(tx, orgId, wh, sections.taskTypes, w.staleBefore)).map((r) => [
          r.type,
          r,
        ]),
      );
      result.work = {
        types: sections.taskTypes.map((type) => {
          const r = found.get(type);
          return {
            type,
            open: r?.open ?? 0,
            inProgress: r?.inProgress ?? 0,
            oldestOpenAt: r?.oldestOpenAt ? iso(new Date(r.oldestOpenAt)) : null,
            staleOpen: r?.staleOpen ?? 0,
          };
        }),
      };
    }
    if (sections.inbound) {
      const i = await inboundSummary(tx, orgId, wh, w);
      result.inbound = {
        byStatus: statusCounts(OPEN_ASN_STATUSES, i.statuses),
        expectedToday: i.expectedToday,
        unitsReceivedToday: i.unitsReceivedToday,
        damagedUnits: i.damagedUnits,
      };
    }
    if (sections.outbound) {
      const o = await outboundSummary(tx, orgId, wh, w);
      result.outbound = {
        byStatus: statusCounts(OPEN_ORDER_STATUSES, o.statuses),
        ordersShippedToday: o.ordersShippedToday,
        unitsShippedToday: o.unitsShippedToday,
        dueOrLate: o.dueOrLate,
      };
    }
    if (sections.movements) {
      const m = await movementsByDay(tx, orgId, wh, chosen.timezone, w.movementStart);
      result.movements = fillMovementDays(w.today, DASHBOARD_MOVEMENT_DAYS, m);
    }
    return result;
  }

  return {
    async summary(ctx, query) {
      const sections = visibleSections(ctx.auth?.permissions ?? []);
      const started = performance.now();
      const dashboard = await db.transaction((tx) => build(tx, ctx, query, sections), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      ctx.log.debug(
        { warehouseId: dashboard.warehouse?.id, ms: Math.round(performance.now() - started) },
        'dashboard built',
      );
      return dashboard;
    },
  };
}
