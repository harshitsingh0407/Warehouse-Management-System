import {
  CreateItemSchema,
  CreateLocationSchema,
  CreatePartnerSchema,
  CreateWarehouseSchema,
  ErrorCode,
  type ImportResource,
} from '@wms/shared';
import type { z } from 'zod';
import type { DbExecutor } from '../../../db/client.js';
import { ValidationError } from '../../../lib/errors.js';
import type { RequestContext } from '../../../lib/request-context.js';
import { zodIssuesToFieldErrors } from '../../../middleware/validate.js';
import { referenceNotFound, ruleViolation, tenantOf } from '../../../lib/guards.js';
import { itemOps } from '../items/item.service.js';
import { locationOps } from '../locations/location.service.js';
import { locationsByCode } from '../lookup/lookup.repository.js';
import { partnerOps } from '../partners/partner.service.js';
import { warehouseOps } from '../warehouses/warehouse.service.js';

/**
 * One importer per resource: turn a CSV row into a create or an update by CODE ("upsert"),
 * using the very same service operations as the API, so the same rules apply.
 *
 * Column semantics (documented in handbook 07):
 *  - a column that is NOT in the file is left untouched on existing records;
 *  - a column that IS in the file is applied; an empty cell clears an optional field
 *    (email, description, home bin…). Empty `timezone`/`uom` keep the current value/default.
 *  - structural fields (location kind/parent, partner type) can't change after creation.
 */
export type RowOutcome = 'created' | 'updated' | 'unchanged';

export type RowImporter = (
  exec: DbExecutor,
  ctx: RequestContext,
  values: Record<string, string>,
  columns: ReadonlySet<string>,
) => Promise<RowOutcome>;

/** Validate with a shared schema; problems are reported as `body.<field>` like the API does. */
function parseRow<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ValidationError(
      zodIssuesToFieldErrors(result.error.issues).map((e) => ({ ...e, path: `body.${e.path}` })),
    );
  }
  return result.data;
}

const blankToUndefined = (v: string | undefined) => (v === undefined || v === '' ? undefined : v);
/** Only pass a field when its column is in the file. */
const ifPresent = <T>(columns: ReadonlySet<string>, name: string, value: T): T | undefined =>
  columns.has(name) ? value : undefined;

async function warehouseByCode(exec: DbExecutor, ctx: RequestContext, raw: string, path: string) {
  const code = raw.trim().toUpperCase();
  if (!code) throw new ValidationError([{ path, message: 'Warehouse is required' }]);
  const warehouse = await warehouseOps().findByCode(exec, ctx, code);
  if (!warehouse) throw referenceNotFound(path, `Warehouse ${code} not found.`);
  return warehouse;
}

const importWarehouse: RowImporter = async (exec, ctx, v) => {
  const ops = warehouseOps();
  const input = parseRow(CreateWarehouseSchema, {
    code: v.code,
    name: v.name,
    timezone: blankToUndefined(v.timezone),
  });
  const existing = await ops.findByCode(exec, ctx, input.code, true);
  if (!existing) {
    await ops.create(exec, ctx, input, 'import');
    return 'created';
  }
  const patch = {
    name: input.name,
    ...(blankToUndefined(v.timezone) ? { timezone: input.timezone } : {}),
  };
  const { changed } = await ops.update(exec, ctx, existing, patch, 'import');
  return changed ? 'updated' : 'unchanged';
};

const importLocation: RowImporter = async (exec, ctx, v, columns) => {
  const ops = locationOps();
  const warehouse = await warehouseByCode(exec, ctx, v.warehouse ?? '', 'body.warehouse');

  let parentId: string | null = null;
  const parentCode = (v.parent ?? '').trim().toUpperCase();
  if (parentCode) {
    // The parent may be an existing location or one created by an EARLIER row of this file
    // (same transaction), so order the file top-down: zones, then aisles, then bins.
    const parentRow = await ops.findByCode(exec, ctx, warehouse.id, parentCode);
    if (!parentRow) {
      throw referenceNotFound(
        'body.parent',
        `Parent ${parentCode} not found in ${warehouse.code} (list parents before their children).`,
      );
    }
    parentId = parentRow.id;
  }

  const input = parseRow(CreateLocationSchema, {
    warehouseId: warehouse.id,
    parentId,
    code: v.code,
    name: v.name,
    kind: v.kind?.toUpperCase(),
    type: v.type?.toUpperCase(),
  });
  const existing = await ops.findByCode(exec, ctx, warehouse.id, input.code, 'update');
  if (!existing) {
    await ops.create(exec, ctx, input, 'import');
    return 'created';
  }
  if (existing.kind !== input.kind) {
    throw ruleViolation(
      ErrorCode.INVALID_HIERARCHY,
      'body.kind',
      `Kind can't change after creation (${existing.code} is a ${existing.kind}).`,
    );
  }
  if (existing.parentId !== input.parentId) {
    throw ruleViolation(
      ErrorCode.INVALID_HIERARCHY,
      'body.parent',
      `Parent can't change after creation (${existing.code} is at ${existing.path}).`,
    );
  }
  const patch = { type: input.type, ...(columns.has('name') ? { name: input.name } : {}) };
  const { changed } = await ops.update(exec, ctx, existing, patch, 'import');
  return changed ? 'updated' : 'unchanged';
};

const importItem: RowImporter = async (exec, ctx, v, columns) => {
  const ops = itemOps();
  const { orgId } = tenantOf(ctx);

  // Home bin by code. If the code exists in several warehouses the file must say which one.
  let homeLocationId: string | null = null;
  const homeCode = (v.homeLocation ?? '').trim().toUpperCase();
  if (homeCode) {
    if (blankToUndefined(v.warehouse)) {
      const warehouse = await warehouseByCode(exec, ctx, v.warehouse ?? '', 'body.warehouse');
      const location = await locationOps().findByCode(exec, ctx, warehouse.id, homeCode);
      if (!location) {
        throw referenceNotFound(
          'body.homeLocation',
          `Location ${homeCode} not found in ${warehouse.code}.`,
        );
      }
      homeLocationId = location.id;
    } else {
      const found = await locationsByCode(exec, orgId, homeCode, 'exact', 2);
      if (found.length === 0)
        throw referenceNotFound('body.homeLocation', `Location ${homeCode} not found.`);
      if (found.length > 1) {
        throw new ValidationError([
          {
            path: 'body.homeLocation',
            message: `Location ${homeCode} exists in several warehouses; fill in the warehouse column.`,
          },
        ]);
      }
      homeLocationId = found[0]?.id ?? null;
    }
  }

  const barcodes = (v.barcodes ?? '')
    .split('|')
    .map((b) => b.trim())
    .filter(Boolean);

  const input = parseRow(CreateItemSchema, {
    sku: v.sku,
    name: v.name,
    description: v.description,
    uom: blankToUndefined(v.uom?.toUpperCase()),
    homeLocationId,
    barcodes,
  });
  const existing = await ops.findBySku(exec, ctx, input.sku, true);
  if (!existing) {
    await ops.create(exec, ctx, input, 'import');
    return 'created';
  }
  const patch = {
    name: input.name,
    description: ifPresent(columns, 'description', input.description),
    homeLocationId: ifPresent(columns, 'homeLocation', input.homeLocationId),
    barcodes: ifPresent(columns, 'barcodes', input.barcodes),
  };
  const { changed } = await ops.update(exec, ctx, existing, patch, 'import');
  return changed ? 'updated' : 'unchanged';
};

const importPartner: RowImporter = async (exec, ctx, v, columns) => {
  const ops = partnerOps();
  const input = parseRow(CreatePartnerSchema, { ...v, type: v.type?.toUpperCase() });
  const existing = await ops.findByCode(exec, ctx, input.code, true);
  if (!existing) {
    await ops.create(exec, ctx, input, 'import');
    return 'created';
  }
  if (existing.type !== input.type) {
    throw ruleViolation(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      'body.type',
      `Type can't change after creation (${existing.code} is a ${existing.type}).`,
    );
  }
  const patch = {
    name: input.name,
    email: ifPresent(columns, 'email', input.email),
    phone: ifPresent(columns, 'phone', input.phone),
    addressLine1: ifPresent(columns, 'addressLine1', input.addressLine1),
    city: ifPresent(columns, 'city', input.city),
    postalCode: ifPresent(columns, 'postalCode', input.postalCode),
    country: ifPresent(columns, 'country', input.country),
  };
  const { changed } = await ops.update(exec, ctx, existing, patch, 'import');
  return changed ? 'updated' : 'unchanged';
};

export const IMPORTERS: Readonly<Record<ImportResource, RowImporter>> = {
  warehouses: importWarehouse,
  locations: importLocation,
  items: importItem,
  partners: importPartner,
};
