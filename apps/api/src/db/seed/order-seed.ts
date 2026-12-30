import { readFile } from 'node:fs/promises';
import { parse } from 'csv-parse/sync';
import { and, eq } from 'drizzle-orm';
import type { Logger } from '../../lib/logger.js';
import { tenantOf } from '../../lib/guards.js';
import { createOutboundService } from '../../modules/outbound/outbound.service.js';
import type { Db } from '../client.js';
import { items, orders, partners, warehouses } from '../schema/index.js';
import { SEED_DIR, seedActorContext } from './master-data-seed.js';

/**
 * Demo sales orders (apps/api/seed-data/orders.csv, one row per line), created THROUGH the
 * outbound service so the seed obeys the same rules as a manager: the customer must be a
 * CUSTOMER, items must exist, the order starts OPEN. Nothing is allocated here: SO-5001 needs
 * SKU-100, which only exists after ASN-1001 has been received and put away (demo rows 1–7).
 *
 * An order that already exists is left alone. `pnpm db:reset` gives a fresh OPEN SO-5001.
 */
interface Row {
  orderNumber: string;
  customer: string;
  warehouse: string;
  sku: string;
  qty: string;
  notes: string;
}

export async function seedOrders(db: Db, logger: Logger): Promise<{ created: string[] }> {
  const ctx = await seedActorContext(db, logger);
  const { orgId } = tenantOf(ctx);
  const csv = await readFile(new URL('orders.csv', SEED_DIR), 'utf8');
  const rows = parse(csv, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as Row[];

  const byNumber = new Map<string, Row[]>();
  for (const row of rows)
    byNumber.set(row.orderNumber, [...(byNumber.get(row.orderNumber) ?? []), row]);

  const service = createOutboundService(db);
  const created: string[] = [];
  for (const [orderNumber, lines] of byNumber) {
    const [existing] = await db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.orgId, orgId), eq(orders.orderNumber, orderNumber)));
    if (existing) {
      logger.info({ orderNumber }, 'order seed skipped: already exists');
      continue;
    }
    const first = lines[0]!;
    const [customer] = await db
      .select({ id: partners.id })
      .from(partners)
      .where(and(eq(partners.orgId, orgId), eq(partners.code, first.customer)));
    const [warehouse] = await db
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(and(eq(warehouses.orgId, orgId), eq(warehouses.code, first.warehouse)));
    if (!customer || !warehouse) {
      throw new Error(
        `Order seed: unknown customer ${first.customer} or warehouse ${first.warehouse}`,
      );
    }
    const orderLines = [];
    for (const line of lines) {
      const [item] = await db
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.orgId, orgId), eq(items.sku, line.sku)));
      if (!item) throw new Error(`Order seed: unknown SKU ${line.sku}`);
      orderLines.push({ itemId: item.id, qty: Number(line.qty) });
    }
    await service.create(ctx, {
      orderNumber,
      customerId: customer.id,
      warehouseId: warehouse.id,
      shipBy: null,
      notes: first.notes || null,
      lines: orderLines,
    });
    created.push(orderNumber);
  }
  logger.info({ created }, 'seeded orders');
  return { created };
}
