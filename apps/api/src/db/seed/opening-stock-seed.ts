import { readFile } from 'node:fs/promises';
import { parse } from 'csv-parse/sync';
import { and, eq } from 'drizzle-orm';
import { withTx, type Db } from '../client.js';
import type { Logger } from '../../lib/logger.js';
import { tenantOf } from '../../lib/guards.js';
import { hasAnyLedgerEntry } from '../../modules/inventory/inventory.repository.js';
import { postMovement, type PostLine } from '../../modules/inventory/inventory.posting.js';
import { items, locations, warehouses } from '../schema/index.js';
import { SEED_DIR, seedActorContext } from './master-data-seed.js';

/**
 * Demo opening stock (apps/api/seed-data/opening-stock.csv), posted THROUGH postMovement() as
 * one ADJUSTMENT with reason INITIAL_STOCK: the seed obeys the same rules as a user and leaves
 * a proper ledger trail.
 *
 * Unlike master data, stock can't be "upserted": re-posting would ADD the quantities again.
 * So it runs only while the organization has no ledger entries at all. SKU-100 is deliberately
 * absent: the demo story starts with a truck delivering 10 drills (Phase 5).
 */
interface Row {
  warehouse: string;
  location: string;
  sku: string;
  qty: string;
}

export async function seedOpeningStock(
  db: Db,
  logger: Logger,
  /** Phase 9: with demo history the opening stock is dated before it (15 days back). */
  options: { occurredAt?: Date } = {},
): Promise<{ posted: boolean; lines: number }> {
  const ctx = await seedActorContext(db, logger);
  const { orgId } = tenantOf(ctx);
  if (await hasAnyLedgerEntry(db, orgId)) {
    logger.info('opening stock skipped: the organization already has ledger entries');
    return { posted: false, lines: 0 };
  }

  const csv = await readFile(new URL('opening-stock.csv', SEED_DIR), 'utf8');
  const rows = parse(csv, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as Row[];

  const lines: PostLine[] = [];
  for (const row of rows) {
    const [loc] = await db
      .select({ id: locations.id })
      .from(locations)
      .innerJoin(
        warehouses,
        and(eq(warehouses.orgId, locations.orgId), eq(warehouses.id, locations.warehouseId)),
      )
      .where(
        and(
          eq(locations.orgId, orgId),
          eq(warehouses.code, row.warehouse),
          eq(locations.code, row.location),
        ),
      );
    const [item] = await db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.orgId, orgId), eq(items.sku, row.sku)));
    if (!loc || !item) {
      throw new Error(`opening stock: unknown ${row.warehouse}/${row.location} or ${row.sku}`);
    }
    lines.push({ locationId: loc.id, itemId: item.id, qtyDelta: Number(row.qty) });
  }

  const { movementId } = await withTx(db, (tx) =>
    postMovement(tx, ctx, {
      type: 'ADJUSTMENT',
      reason: 'INITIAL_STOCK',
      reference: 'SEED',
      note: 'Demo opening stock',
      lines,
      ...(options.occurredAt ? { occurredAt: options.occurredAt } : {}),
    }),
  );
  logger.info({ movementId, lines: lines.length }, 'seeded opening stock');
  return { posted: true, lines: lines.length };
}
