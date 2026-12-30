import {
  Permission,
  type Balance,
  type BalanceListQuery,
  type CreateAdjustment,
  type CreateMove,
  type LedgerEntry,
  type LedgerListQuery,
  type ListResponse,
  type MovementResult,
  type MovementType,
  type ReconcileReport,
} from '@wms/shared';
import type { Db, DbExecutor, Tx } from '../../db/client.js';
import { commandTx } from '../../lib/command-tx.js';
import { iso, notFound, tenantOf } from '../../lib/guards.js';
import { decodeCursor, toPage } from '../../lib/keyset.js';
import { ValidationError } from '../../lib/errors.js';
import type { RequestContext } from '../../lib/request-context.js';
import { findLocation } from '../masterdata/locations/location.repository.js';
import {
  findReconcileMismatches,
  listBalances,
  listLedger,
  type BalanceViewRow,
  type LedgerCursor,
  type LedgerViewRow,
} from './inventory.repository.js';
import { postMovement } from './inventory.posting.js';

/**
 * Inventory use cases. Reads go straight to the repository; every write is a movement handed
 * to postMovement() (the single write path) inside one transaction that also completes the
 * request's idempotency key.
 */
export interface InventoryService {
  listBalances(ctx: RequestContext, query: BalanceListQuery): Promise<ListResponse<Balance>>;
  listLedger(ctx: RequestContext, query: LedgerListQuery): Promise<ListResponse<LedgerEntry>>;
  adjust(ctx: RequestContext, input: CreateAdjustment): Promise<MovementResult>;
  move(ctx: RequestContext, input: CreateMove): Promise<MovementResult>;
  reconcile(ctx: RequestContext): Promise<ReconcileReport>;
}

export function toBalance(row: BalanceViewRow): Balance {
  return {
    id: row.id,
    warehouseId: row.warehouseId,
    warehouseCode: row.warehouseCode,
    locationId: row.locationId,
    locationCode: row.locationCode,
    locationPath: row.locationPath,
    locationType: row.locationType,
    itemId: row.itemId,
    sku: row.sku,
    itemName: row.itemName,
    onHand: row.onHand,
    allocated: row.allocated,
    available: row.onHand - row.allocated,
    updatedAt: iso(row.updatedAt),
  };
}

export function toLedgerEntry(row: LedgerViewRow): LedgerEntry {
  return {
    id: row.id,
    movementId: row.movementId,
    type: row.type,
    warehouseCode: row.warehouseCode,
    locationId: row.locationId,
    locationCode: row.locationCode,
    itemId: row.itemId,
    sku: row.sku,
    itemName: row.itemName,
    qtyDelta: row.qtyDelta,
    balanceAfter: row.balanceAfter,
    reason: row.reason,
    note: row.note,
    reference: row.reference,
    userId: row.userId,
    userName: row.userName,
    createdAt: iso(row.createdAt),
  };
}

// The ledger sorts by time, so its cursor is (created_at text, id), not master data's (code, id).
function encodeLedgerCursor(c: LedgerCursor): string {
  return Buffer.from(JSON.stringify([c.createdAt, c.id]), 'utf8').toString('base64url');
}
function decodeLedgerCursor(raw: string | undefined): LedgerCursor | undefined {
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      !Number.isNaN(Date.parse(value[0])) &&
      typeof value[1] === 'string' &&
      /^[0-9a-f-]{36}$/i.test(value[1])
    ) {
      return { createdAt: value[0], id: value[1] };
    }
  } catch {
    // fall through
  }
  throw new ValidationError([{ path: 'query.cursor', message: 'Invalid cursor' }]);
}

async function movementResult(
  exec: DbExecutor,
  orgId: string,
  movementId: string,
  type: MovementType,
): Promise<MovementResult> {
  const rows = await listLedger(exec, orgId, { movementId, limit: 100 });
  // Ledger order is newest first; within one movement show the entries in posting order.
  const entries = rows.map(toLedgerEntry).sort((a, b) => (a.id < b.id ? -1 : 1));
  return { movementId, type, entries };
}

/**
 * Who may read stock in a bin that is being blind-counted: the same people who see expected
 * quantities on the count itself (counts:approve). See notInOpenCount in the repository.
 */
const canSeeExpectedCounts = (ctx: RequestContext) =>
  ctx.auth?.permissions.includes(Permission.COUNTS_APPROVE) ?? false;

export function createInventoryService(db: Db): InventoryService {
  /** The movement, its read-back and the idempotency key's stored response commit together. */
  const inTx = <T>(ctx: RequestContext, status: number, fn: (tx: Tx) => Promise<T>) =>
    commandTx(db, ctx, status, fn);

  return {
    async listBalances(ctx, query) {
      const { orgId } = tenantOf(ctx);
      let subtree: { warehouseId: string; locationId: string; path: string } | undefined;
      if (query.locationId) {
        const location = await findLocation(db, orgId, query.locationId);
        if (!location) throw notFound('Location');
        subtree = {
          warehouseId: location.warehouseId,
          locationId: location.id,
          path: location.path,
        };
      }
      const rows = await listBalances(db, orgId, {
        hideBinsInOpenCount: !canSeeExpectedCounts(ctx),
        q: query.q,
        warehouseId: query.warehouseId,
        subtree,
        itemId: query.itemId,
        hideZero: query.hideZero,
        cursor: decodeCursor(query.cursor),
        limit: query.limit,
      });
      return toPage(rows.map(toBalance), query.limit, (b) => ({ code: b.locationCode, id: b.id }));
    },

    async listLedger(ctx, query) {
      const { orgId } = tenantOf(ctx);
      const rows = await listLedger(db, orgId, {
        hideBinsInOpenCount: !canSeeExpectedCounts(ctx),
        itemId: query.itemId,
        locationId: query.locationId,
        movementId: query.movementId,
        type: query.type,
        from: query.from,
        to: query.to,
        cursor: decodeLedgerCursor(query.cursor),
        limit: query.limit,
      });
      const hasMore = rows.length > query.limit;
      const kept = hasMore ? rows.slice(0, query.limit) : rows;
      const last = kept.at(-1);
      return {
        data: kept.map(toLedgerEntry),
        page: {
          limit: query.limit,
          nextCursor:
            hasMore && last
              ? encodeLedgerCursor({ createdAt: last.createdAtText, id: last.id })
              : null,
        },
      };
    },

    async adjust(ctx, input) {
      const { orgId } = tenantOf(ctx);
      const result = await inTx(ctx, 201, async (tx) => {
        const posted = await postMovement(tx, ctx, {
          type: 'ADJUSTMENT',
          reason: input.reason,
          note: input.note,
          lines: [
            {
              locationId: input.locationId,
              itemId: input.itemId,
              qtyDelta: input.qtyDelta,
              fields: { location: 'body.locationId', item: 'body.itemId', qty: 'body.qtyDelta' },
            },
          ],
        });
        return movementResult(tx, orgId, posted.movementId, 'ADJUSTMENT');
      });
      ctx.log.info(
        { movementId: result.movementId, reason: input.reason, qtyDelta: input.qtyDelta },
        'stock adjusted',
      );
      return result;
    },

    async move(ctx, input) {
      const { orgId } = tenantOf(ctx);
      return inTx(ctx, 201, async (tx) => {
        const posted = await postMovement(tx, ctx, {
          type: 'MOVE',
          note: input.note,
          lines: [
            {
              locationId: input.fromLocationId,
              itemId: input.itemId,
              qtyDelta: -input.qty,
              fields: { location: 'body.fromLocationId', item: 'body.itemId', qty: 'body.qty' },
            },
            {
              locationId: input.toLocationId,
              itemId: input.itemId,
              qtyDelta: input.qty,
              fields: { location: 'body.toLocationId', item: 'body.itemId', qty: 'body.qty' },
            },
          ],
        });
        return movementResult(tx, orgId, posted.movementId, 'MOVE');
      });
    },

    async reconcile(ctx) {
      const { orgId } = tenantOf(ctx);
      const { balancesChecked, mismatches } = await findReconcileMismatches(db, orgId);
      if (mismatches.length > 0) {
        // Should never happen; if it does, it is a bug worth waking someone for.
        ctx.log.error({ mismatches }, 'inventory ledger and balances disagree');
      }
      return {
        checkedAt: new Date().toISOString(),
        balancesChecked,
        ok: mismatches.length === 0,
        mismatches,
      };
    },
  };
}
