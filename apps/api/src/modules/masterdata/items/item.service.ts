import {
  ErrorCode,
  type CreateItem,
  type Item,
  type ItemListQuerySchema,
  type ListResponse,
  type UpdateItem,
} from '@wms/shared';
import type { z } from 'zod';
import { withTx, type Db, type DbExecutor } from '../../../db/client.js';
import { ConflictError } from '../../../lib/errors.js';
import type { RequestContext } from '../../../lib/request-context.js';
import { stockSummary } from '../../inventory/inventory.repository.js';
import { auditCreated, auditUpdated } from '../common/audit.js';
import { diff } from '../common/diff.js';
import {
  assertVersion,
  duplicateError,
  iso,
  notFound,
  referenceNotFound,
  ruleViolation,
  tenantOf,
  type ChangeSource,
} from '../../../lib/guards.js';
import { decodeCursor, toPage } from '../../../lib/keyset.js';
import type { ResourceService } from '../common/resource-routes.js';
import { findLocation } from '../locations/location.repository.js';
import {
  findBarcodeOwners,
  findItem,
  findItemBySku,
  findItemView,
  insertItem,
  listBarcodes,
  listItems,
  replaceBarcodes,
  updateItem,
  type ItemRow,
  type ItemViewRow,
} from './item.repository.js';

type ItemListQuery = z.infer<typeof ItemListQuerySchema>;
export type ItemPatch = Omit<UpdateItem, 'version'>;

export function toItem(row: ItemViewRow): Item {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    description: row.description,
    uom: row.uom,
    homeLocation:
      row.homeLocationId && row.homeLocationCode && row.homeWarehouseCode
        ? {
            id: row.homeLocationId,
            code: row.homeLocationCode,
            warehouseCode: row.homeWarehouseCode,
          }
        : null,
    barcodes: row.barcodes,
    isActive: row.isActive,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/** The home location must be an active BIN of this organization (only bins hold stock). */
async function assertHomeLocation(exec: DbExecutor, orgId: string, id: string | null | undefined) {
  if (!id) return;
  const location = await findLocation(exec, orgId, id);
  if (!location) throw referenceNotFound('body.homeLocationId', 'Home location not found.');
  if (location.kind !== 'BIN') {
    throw ruleViolation(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      'body.homeLocationId',
      `Home location must be a BIN (${location.code} is a ${location.kind}).`,
    );
  }
  if (!location.isActive) {
    throw ruleViolation(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      'body.homeLocationId',
      `Home location ${location.code} is inactive.`,
    );
  }
}

/**
 * A barcode identifies exactly ONE item: scanning it must never be ambiguous. The primary key
 * (org_id, barcode) guarantees it; this check runs first to name the item that owns it.
 */
async function assertBarcodesFree(
  exec: DbExecutor,
  orgId: string,
  barcodes: string[],
  exceptItemId?: string,
) {
  const owners = await findBarcodeOwners(exec, orgId, barcodes, exceptItemId);
  if (owners.length > 0) {
    const list = owners.map((o) => `${o.barcode} (${o.sku})`).join(', ');
    const message = `Barcode already assigned to another item: ${list}.`;
    throw new ConflictError(ErrorCode.DUPLICATE_CODE, {
      detail: message,
      errors: [{ path: 'body.barcodes', message }],
    });
  }
}

function barcodeConflict(err: unknown): unknown {
  return (
    duplicateError(
      err,
      'item_barcodes_pk',
      'body.barcodes',
      'A barcode was just assigned to another item. Reload and try again.',
    ) ?? err
  );
}

export function itemOps() {
  return {
    findBySku(exec: DbExecutor, ctx: RequestContext, sku: string, lock = false) {
      return findItemBySku(exec, tenantOf(ctx).orgId, sku, lock);
    },

    barcodesOf(exec: DbExecutor, ctx: RequestContext, itemId: string) {
      return listBarcodes(exec, tenantOf(ctx).orgId, itemId);
    },

    async create(
      exec: DbExecutor,
      ctx: RequestContext,
      input: CreateItem,
      source: ChangeSource,
    ): Promise<ItemRow> {
      const { orgId } = tenantOf(ctx);
      const { barcodes, ...columns } = input;
      await assertHomeLocation(exec, orgId, columns.homeLocationId);
      await assertBarcodesFree(exec, orgId, barcodes);

      let row: ItemRow;
      try {
        row = await insertItem(exec, { orgId, ...columns });
      } catch (err) {
        throw (
          duplicateError(
            err,
            'items_org_sku_uq',
            'body.sku',
            `SKU "${input.sku}" is already in use.`,
          ) ?? err
        );
      }
      try {
        await replaceBarcodes(exec, orgId, row.id, barcodes);
      } catch (err) {
        throw barcodeConflict(err);
      }
      await auditCreated(exec, ctx, 'item', { id: row.id, code: row.sku }, input, source);
      return row;
    },

    /** `current` must have been read FOR UPDATE in this transaction. */
    async update(
      exec: DbExecutor,
      ctx: RequestContext,
      current: ItemRow,
      patch: ItemPatch,
      source: ChangeSource,
    ): Promise<{ row: ItemRow; changed: boolean }> {
      const currentBarcodes = await listBarcodes(exec, current.orgId, current.id);
      const { set, changes } = diff({ ...current, barcodes: currentBarcodes }, patch);
      if (Object.keys(changes).length === 0) return { row: current, changed: false };

      const { barcodes, ...columns } = set;
      if (columns.isActive === false) {
        const stock = await stockSummary(exec, current.orgId, { itemId: current.id });
        if (stock.units > 0) {
          throw ruleViolation(
            ErrorCode.IN_USE,
            'body.isActive',
            `${current.sku} still has ${stock.units} unit(s) in ${stock.bins} bin(s). Adjust them to 0 first.`,
          );
        }
      }
      if ('homeLocationId' in columns) {
        await assertHomeLocation(exec, current.orgId, columns.homeLocationId);
      }
      if (barcodes) {
        await assertBarcodesFree(exec, current.orgId, barcodes, current.id);
        try {
          await replaceBarcodes(exec, current.orgId, current.id, barcodes);
        } catch (err) {
          throw barcodeConflict(err);
        }
      }
      // Bumps the version even when only barcodes changed: they are part of the item.
      const row = await updateItem(exec, current.orgId, current.id, columns);
      await auditUpdated(exec, ctx, 'item', { id: row.id, code: row.sku }, changes, source);
      return { row, changed: true };
    },
  };
}

export type ItemService = ResourceService<Item, CreateItem, UpdateItem, ItemListQuery>;

export function createItemService(db: Db): ItemService {
  const ops = itemOps();

  async function view(exec: DbExecutor, orgId: string, id: string): Promise<Item> {
    const row = await findItemView(exec, orgId, id);
    if (!row) throw notFound('Item');
    return toItem(row);
  }

  return {
    async list(ctx, query): Promise<ListResponse<Item>> {
      const rows = await listItems(db, tenantOf(ctx).orgId, {
        ...query,
        cursor: decodeCursor(query.cursor),
      });
      return toPage(rows.map(toItem), query.limit, (i) => ({ code: i.sku, id: i.id }));
    },

    get(ctx, id) {
      return view(db, tenantOf(ctx).orgId, id);
    },

    async create(ctx, input) {
      const { orgId } = tenantOf(ctx);
      const created = await withTx(db, async (tx) => {
        const row = await ops.create(tx, ctx, input, 'api');
        return view(tx, orgId, row.id);
      });
      ctx.log.info({ itemId: created.id, sku: created.sku }, 'item created');
      return created;
    },

    update(ctx, id, { version, ...patch }) {
      const { orgId } = tenantOf(ctx);
      return withTx(db, async (tx) => {
        const current = await findItem(tx, orgId, id, true);
        if (!current) throw notFound('Item');
        assertVersion('Item', current.version, version);
        await ops.update(tx, ctx, current, patch, 'api');
        return view(tx, orgId, id);
      });
    },
  };
}
