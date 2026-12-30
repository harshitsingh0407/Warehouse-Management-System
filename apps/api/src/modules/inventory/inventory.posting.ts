import { ErrorCode, type AdjustmentReason, type MovementType } from '@wms/shared';
import type { Tx } from '../../db/client.js';
import { BusinessRuleError } from '../../lib/errors.js';
import { referenceNotFound, ruleViolation, tenantOf } from '../../lib/guards.js';
import { newId } from '../../lib/ids.js';
import type { RequestContext } from '../../lib/request-context.js';
import {
  insertLedgerEntries,
  lockBalances,
  lockItemsForPosting,
  lockLocationsForPosting,
  setBalance,
  type BalanceKey,
  type BalanceRow,
  type LedgerRow,
} from './inventory.repository.js';

/**
 * inventory.post(): THE ONLY CODE THAT CHANGES STOCK (ADR-0005, architecture §4.3).
 *
 * Adjustments (Phase 4), receipts and putaway (Phase 5), picks and shipments (Phase 6) and
 * count approvals (Phase 7) all describe their effect as a movement — a list of signed lines,
 * one per bin × item — and hand it to this function inside their own transaction:
 *
 *   MOVE 5 × SKU-100  A-01-02 → A-01-03   =  [ {A-01-02, SKU-100, −5}, {A-01-03, SKU-100, +5} ]
 *
 * What happens, in order, all in the caller's transaction:
 *   1. Bins and items are checked (exist in this tenant, active, a BIN, one warehouse) and
 *      locked FOR SHARE, so they can't be deactivated mid-movement.
 *   2. Balance rows are created if missing and locked FOR UPDATE in (location, item) order.
 *      A concurrent movement on the same bin waits here; fixed order = no deadlocks.
 *   3. New on-hand is computed; going below 0 or below `allocated` → 422 INSUFFICIENT_STOCK.
 *   4. One ledger row per line (with the running balance) is inserted; balances are updated.
 * Commit makes ledger and balances change together. Any error rolls both back.
 *
 * Because one function does this, there is one place to test, to secure and to optimise.
 */

export interface PostLine extends BalanceKey {
  /** Signed: + into the bin, − out of it. Never 0. */
  qtyDelta: number;
  /**
   * Optional change to the bin's reservation (Phase 6). A PICK moves units AND their
   * reservation from the storage bin to staging (−n / +n); a SHIP removes both from staging.
   * The check "on hand never below allocated" uses the NEW allocated value, so a pick may take
   * the reserved units it is releasing, but nobody may take units reserved for someone else.
   */
  allocatedDelta?: number;
  /** Field paths for error messages, so a form highlights the right input. */
  fields?: { location?: string; item?: string; qty?: string };
}

export interface MovementInput {
  type: MovementType;
  lines: PostLine[];
  reason?: AdjustmentReason | null;
  note?: string | null;
  reference?: string | null;
  /**
   * When the movement happened, if not "now" (Phase 9). ONLY for the demo-history seed and for
   * tests that need yesterday's movements; services never pass it, so real stock changes always
   * carry the database's own clock. The history seed posts in date order and only into bins it
   * owns, so the running balances stay correct in time order too.
   */
  occurredAt?: Date;
}

export interface PostedMovement {
  movementId: string;
  entries: LedgerRow[];
}

const keyOf = (k: BalanceKey) => `${k.locationId}|${k.itemId}`;

/**
 * Plain code-unit order (not localeCompare, whose rules depend on the locale). For lowercase
 * UUID text this is exactly PostgreSQL's uuid ordering, so our sort matches ORDER BY in SQL.
 */
const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export async function postMovement(
  tx: Tx,
  ctx: RequestContext,
  input: MovementInput,
): Promise<PostedMovement> {
  const { orgId, userId } = tenantOf(ctx);
  const { lines } = input;

  // Programming errors (not user input): callers build lines from validated data.
  if (lines.length === 0) throw new Error('postMovement: a movement needs at least one line');
  const seen = new Set<string>();
  for (const line of lines) {
    if (!Number.isInteger(line.qtyDelta) || line.qtyDelta === 0) {
      throw new Error('postMovement: qtyDelta must be a non-zero integer');
    }
    if (seen.has(keyOf(line)))
      throw new Error('postMovement: duplicate bin × item in one movement');
    seen.add(keyOf(line));
  }
  if (input.type === 'ADJUSTMENT' && !input.reason) {
    throw new Error('postMovement: an ADJUSTMENT needs a reason');
  }

  // 1. Bins and items: validate + FOR SHARE (in id order, like every other caller).
  const locationIds = [...new Set(lines.map((l) => l.locationId))].sort();
  const itemIds = [...new Set(lines.map((l) => l.itemId))].sort();
  const bins = new Map(
    (await lockLocationsForPosting(tx, orgId, locationIds)).map((b) => [b.id, b]),
  );
  const skus = new Map((await lockItemsForPosting(tx, orgId, itemIds)).map((i) => [i.id, i]));

  let warehouseId: string | undefined;
  for (const line of lines) {
    const locPath = line.fields?.location ?? 'locationId';
    const bin = bins.get(line.locationId);
    if (!bin) throw referenceNotFound(locPath, 'Location not found.');
    if (bin.kind !== 'BIN') {
      throw ruleViolation(
        ErrorCode.BUSINESS_RULE_VIOLATION,
        locPath,
        `${bin.code} is a ${bin.kind}: stock can only be held in a BIN.`,
      );
    }
    if (!bin.isActive) {
      throw ruleViolation(
        ErrorCode.BUSINESS_RULE_VIOLATION,
        locPath,
        `Bin ${bin.code} is inactive.`,
      );
    }
    warehouseId ??= bin.warehouseId;
    if (bin.warehouseId !== warehouseId) {
      throw ruleViolation(
        ErrorCode.BUSINESS_RULE_VIOLATION,
        locPath,
        'All bins of one movement must be in the same warehouse.',
      );
    }
    const itemPath = line.fields?.item ?? 'itemId';
    const item = skus.get(line.itemId);
    if (!item) throw referenceNotFound(itemPath, 'Item not found.');
    if (!item.isActive) {
      throw ruleViolation(
        ErrorCode.BUSINESS_RULE_VIOLATION,
        itemPath,
        `Item ${item.sku} is inactive.`,
      );
    }
  }

  // 2. Balances: create if missing, lock FOR UPDATE in (location_id, item_id) order.
  const sortedKeys = lines
    .map(({ locationId, itemId }) => ({ locationId, itemId }))
    .sort((a, b) => byCodeUnits(a.locationId, b.locationId) || byCodeUnits(a.itemId, b.itemId));
  const balances = new Map((await lockBalances(tx, orgId, sortedKeys)).map((b) => [keyOf(b), b]));

  // 3. Compute and check. The CHECK constraints would also refuse, but with a 409 and no
  //    explanation; this gives the operator a sentence they can act on.
  const movementId = newId();
  const ledgerRows = lines.map((line) => {
    const balance = balances.get(keyOf(line));
    if (!balance) throw new Error('postMovement: balance row missing after lock');
    const after = balance.onHand + line.qtyDelta;
    const allocatedAfter = balance.allocated + (line.allocatedDelta ?? 0);
    if (allocatedAfter < 0) {
      throw new Error('postMovement: allocatedDelta would make the reservation negative');
    }
    if (after < allocatedAfter) {
      const bin = bins.get(line.locationId)!;
      const sku = skus.get(line.itemId)!.sku;
      const available = balance.onHand - balance.allocated;
      const detail =
        balance.allocated > 0
          ? `Only ${available} ${sku} available in ${bin.code} (${balance.onHand} on hand, ${balance.allocated} allocated to orders); can't remove ${-line.qtyDelta}.`
          : `Only ${balance.onHand} ${sku} in ${bin.code}; can't remove ${-line.qtyDelta}.`;
      throw new BusinessRuleError(ErrorCode.INSUFFICIENT_STOCK, {
        detail,
        errors: [{ path: line.fields?.qty ?? 'qtyDelta', message: detail }],
        context: { locationId: line.locationId, itemId: line.itemId, onHand: balance.onHand },
      });
    }
    balance.onHand = after; // keep the in-memory copy current for the update below
    balance.allocated = allocatedAfter;
    return {
      id: newId(),
      orgId,
      movementId,
      type: input.type,
      locationId: line.locationId,
      itemId: line.itemId,
      qtyDelta: line.qtyDelta,
      balanceAfter: after,
      reason: input.reason ?? null,
      note: input.note ?? null,
      reference: input.reference ?? null,
      createdBy: userId,
      ...(input.occurredAt ? { createdAt: input.occurredAt } : {}),
    };
  });

  // 4. Write: ledger rows, then the balances they explain.
  const entries = await insertLedgerEntries(tx, ledgerRows);
  for (const key of sortedKeys) {
    const balance = balances.get(keyOf(key))!;
    await setBalance(tx, orgId, balance.id, {
      onHand: balance.onHand,
      allocated: balance.allocated,
    });
  }

  ctx.log.info(
    {
      movementId,
      type: input.type,
      lines: lines.map((l) => ({ locationId: l.locationId, itemId: l.itemId, qty: l.qtyDelta })),
    },
    'stock posted',
  );
  return { movementId, entries };
}

// ------------------------------------------------------------------ reservations (Phase 6)

/**
 * Lock the balance rows for these bin × item keys FOR UPDATE, in the global
 * (location_id, item_id) order, and return them keyed by "location|item". Allocation calls this
 * to read `available` while nobody else can change it, decides how much to take from each bin,
 * then calls reserveStock() in the same transaction (re-locking rows we hold is free).
 */
export async function lockStock(
  tx: Tx,
  ctx: RequestContext,
  keys: BalanceKey[],
): Promise<Map<string, BalanceRow>> {
  if (keys.length === 0) return new Map();
  const { orgId } = tenantOf(ctx);
  const unique = new Map(
    keys.map((k) => [keyOf(k), { locationId: k.locationId, itemId: k.itemId }]),
  );
  const sorted = [...unique.values()].sort(
    (a, b) => byCodeUnits(a.locationId, b.locationId) || byCodeUnits(a.itemId, b.itemId),
  );
  const rows = await lockBalances(tx, orgId, sorted);
  return new Map(rows.map((b) => [keyOf(b), b]));
}

export const balanceKey = keyOf;

export interface ReserveLine extends BalanceKey {
  /** + reserve units for an order, − give a reservation back. Never 0. */
  allocatedDelta: number;
}

/**
 * Change reservations without moving stock: no ledger rows (a reservation is a promise, not a
 * physical movement), but the same locks in the same order as postMovement(), and the same rule
 * 0 ≤ allocated ≤ on hand. Two orders racing for the last units: the second one waits for the
 * first one's lock, then sees the reduced `available` and gets 422 INSUFFICIENT_STOCK.
 */
export async function reserveStock(
  tx: Tx,
  ctx: RequestContext,
  lines: ReserveLine[],
): Promise<void> {
  if (lines.length === 0) return;
  const { orgId } = tenantOf(ctx);
  const seen = new Set<string>();
  for (const line of lines) {
    if (!Number.isInteger(line.allocatedDelta) || line.allocatedDelta === 0) {
      throw new Error('reserveStock: allocatedDelta must be a non-zero integer');
    }
    if (seen.has(keyOf(line))) throw new Error('reserveStock: duplicate bin × item');
    seen.add(keyOf(line));
  }
  const balances = await lockStock(tx, ctx, lines);
  for (const line of lines) {
    const balance = balances.get(keyOf(line));
    if (!balance) throw new Error('reserveStock: balance row missing after lock');
    const allocated = balance.allocated + line.allocatedDelta;
    if (allocated < 0) throw new Error('reserveStock: reservation would become negative');
    if (allocated > balance.onHand) {
      const available = balance.onHand - balance.allocated;
      const detail = `Only ${available} available in this bin; can't reserve ${line.allocatedDelta}.`;
      throw new BusinessRuleError(ErrorCode.INSUFFICIENT_STOCK, {
        detail,
        context: { locationId: line.locationId, itemId: line.itemId, available },
      });
    }
    balance.allocated = allocated;
  }
  for (const line of [...lines].sort(
    (a, b) => byCodeUnits(a.locationId, b.locationId) || byCodeUnits(a.itemId, b.itemId),
  )) {
    const balance = balances.get(keyOf(line))!;
    await setBalance(tx, orgId, balance.id, {
      onHand: balance.onHand,
      allocated: balance.allocated,
    });
  }
  ctx.log.info(
    {
      lines: lines.map((l) => ({
        locationId: l.locationId,
        itemId: l.itemId,
        delta: l.allocatedDelta,
      })),
    },
    'stock reserved',
  );
}
