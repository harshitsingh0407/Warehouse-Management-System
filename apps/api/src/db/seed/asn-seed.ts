import { readFile } from 'node:fs/promises';
import { parse } from 'csv-parse/sync';
import { and, eq } from 'drizzle-orm';
import type { Logger } from '../../lib/logger.js';
import { tenantOf } from '../../lib/guards.js';
import { createInboundService } from '../../modules/inbound/inbound.service.js';
import type { Db } from '../client.js';
import { asns, items, partners, warehouses } from '../schema/index.js';
import { SEED_DIR, seedActorContext } from './master-data-seed.js';

/**
 * Demo ASNs (apps/api/seed-data/asns.csv, one row per line), created THROUGH the inbound
 * service so the seed obeys the same rules as a manager: supplier must be a SUPPLIER, items
 * must exist, the ASN starts OPEN.
 *
 * An ASN that already exists is left alone — whatever state the demo left it in. `pnpm
 * db:reset` is the way back to a fresh OPEN ASN-1001 for the next rehearsal.
 */
interface Row {
  asnNumber: string;
  supplier: string;
  warehouse: string;
  sku: string;
  expectedQty: string;
  notes: string;
}

export async function seedAsns(db: Db, logger: Logger): Promise<{ created: string[] }> {
  const ctx = await seedActorContext(db, logger);
  const { orgId } = tenantOf(ctx);
  const csv = await readFile(new URL('asns.csv', SEED_DIR), 'utf8');
  const rows = parse(csv, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as Row[];

  const byNumber = new Map<string, Row[]>();
  for (const row of rows)
    byNumber.set(row.asnNumber, [...(byNumber.get(row.asnNumber) ?? []), row]);

  const service = createInboundService(db);
  const created: string[] = [];
  for (const [asnNumber, lines] of byNumber) {
    const [existing] = await db
      .select({ id: asns.id })
      .from(asns)
      .where(and(eq(asns.orgId, orgId), eq(asns.asnNumber, asnNumber)));
    if (existing) {
      logger.info({ asnNumber }, 'ASN seed skipped: already exists');
      continue;
    }
    const first = lines[0]!;
    const [supplier] = await db
      .select({ id: partners.id })
      .from(partners)
      .where(and(eq(partners.orgId, orgId), eq(partners.code, first.supplier)));
    const [warehouse] = await db
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(and(eq(warehouses.orgId, orgId), eq(warehouses.code, first.warehouse)));
    if (!supplier || !warehouse) {
      throw new Error(
        `ASN seed: unknown supplier ${first.supplier} or warehouse ${first.warehouse}`,
      );
    }
    const asnLines = [];
    for (const line of lines) {
      const [item] = await db
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.orgId, orgId), eq(items.sku, line.sku)));
      if (!item) throw new Error(`ASN seed: unknown SKU ${line.sku}`);
      asnLines.push({ itemId: item.id, expectedQty: Number(line.expectedQty) });
    }
    await service.create(ctx, {
      asnNumber,
      supplierId: supplier.id,
      warehouseId: warehouse.id,
      expectedDate: null,
      notes: first.notes || null,
      lines: asnLines,
    });
    created.push(asnNumber);
  }
  logger.info({ created }, 'seeded ASNs');
  return { created };
}
