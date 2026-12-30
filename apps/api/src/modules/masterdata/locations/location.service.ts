import {
  ErrorCode,
  type CreateLocation,
  type ListResponse,
  type Location,
  type LocationKind,
  type LocationListQuerySchema,
  type UpdateLocation,
} from '@wms/shared';
import type { z } from 'zod';
import { withTx, type Db, type DbExecutor } from '../../../db/client.js';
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
import { findWarehouse } from '../warehouses/warehouse.repository.js';
import {
  countActiveChildren,
  findLocation,
  findLocationByCode,
  findLocationView,
  insertLocation,
  listLocations,
  updateLocation,
  type LocationRow,
  type LocationViewRow,
} from './location.repository.js';

type LocationListQuery = z.infer<typeof LocationListQuerySchema>;
export type LocationPatch = Omit<UpdateLocation, 'version'>;

/**
 * Hierarchy order. A child must sit strictly BELOW its parent: a bin under an aisle is fine
 * (levels may be skipped), a zone under a bin is not. BIN is the lowest, so a bin never has
 * children, and only bins hold stock (Phase 4).
 */
export const KIND_RANK: Readonly<Record<LocationKind, number>> = {
  ZONE: 0,
  AISLE: 1,
  RACK: 2,
  LEVEL: 3,
  BIN: 4,
};

export function toLocation(row: LocationViewRow): Location {
  return {
    id: row.id,
    warehouseId: row.warehouseId,
    warehouseCode: row.warehouseCode,
    parentId: row.parentId,
    parentCode: row.parentCode,
    code: row.code,
    name: row.name,
    kind: row.kind,
    type: row.type,
    path: row.path,
    isActive: row.isActive,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function locationOps() {
  return {
    findByCode(
      exec: DbExecutor,
      ctx: RequestContext,
      warehouseId: string,
      code: string,
      lock?: 'update' | 'share',
    ) {
      return findLocationByCode(exec, tenantOf(ctx).orgId, warehouseId, code, lock);
    },

    async create(
      exec: DbExecutor,
      ctx: RequestContext,
      input: CreateLocation,
      source: ChangeSource,
    ): Promise<LocationRow> {
      const { orgId } = tenantOf(ctx);

      const warehouse = await findWarehouse(exec, orgId, input.warehouseId);
      if (!warehouse) throw referenceNotFound('body.warehouseId', 'Warehouse not found.');
      if (!warehouse.isActive) {
        throw ruleViolation(
          ErrorCode.BUSINESS_RULE_VIOLATION,
          'body.warehouseId',
          `Warehouse ${warehouse.code} is inactive.`,
        );
      }

      let path = input.code;
      if (input.parentId) {
        const parentRow = await findLocation(exec, orgId, input.parentId, 'share');
        if (!parentRow) throw referenceNotFound('body.parentId', 'Parent location not found.');
        if (parentRow.warehouseId !== input.warehouseId) {
          throw ruleViolation(
            ErrorCode.INVALID_HIERARCHY,
            'body.parentId',
            `Parent ${parentRow.code} belongs to a different warehouse.`,
          );
        }
        if (!parentRow.isActive) {
          throw ruleViolation(
            ErrorCode.INVALID_HIERARCHY,
            'body.parentId',
            `Parent ${parentRow.code} is inactive.`,
          );
        }
        if (KIND_RANK[parentRow.kind] >= KIND_RANK[input.kind]) {
          throw ruleViolation(
            ErrorCode.INVALID_HIERARCHY,
            'body.kind',
            `A ${input.kind} can't be placed inside a ${parentRow.kind}.`,
          );
        }
        path = `${parentRow.path}/${input.code}`;
      }

      let row: LocationRow;
      try {
        row = await insertLocation(exec, { orgId, ...input, path });
      } catch (err) {
        throw (
          duplicateError(
            err,
            'locations_org_wh_code_uq',
            'body.code',
            `Location code "${input.code}" already exists in warehouse ${warehouse.code}.`,
          ) ?? err
        );
      }
      await auditCreated(exec, ctx, 'location', row, { ...input, path }, source);
      return row;
    },

    /** `current` must have been read FOR UPDATE in this transaction. */
    async update(
      exec: DbExecutor,
      ctx: RequestContext,
      current: LocationRow,
      patch: LocationPatch,
      source: ChangeSource,
    ): Promise<{ row: LocationRow; changed: boolean }> {
      const { set, changes } = diff(current, patch);
      if (Object.keys(changes).length === 0) return { row: current, changed: false };

      if (set.isActive === false) {
        // Deactivating a zone that still has active aisles would leave orphans in the tree.
        const children = await countActiveChildren(exec, current.orgId, current.id);
        if (children > 0) {
          throw ruleViolation(
            ErrorCode.IN_USE,
            'body.isActive',
            `${current.code} still has ${children} active child location(s). Deactivate them first.`,
          );
        }
        // A bin that holds stock can't be switched off: the stock would become unreachable.
        // Race-free: postMovement holds FOR SHARE on the bin, we hold FOR UPDATE (`current`).
        const stock = await stockSummary(exec, current.orgId, { locationId: current.id });
        if (stock.units > 0) {
          throw ruleViolation(
            ErrorCode.IN_USE,
            'body.isActive',
            `${current.code} still holds ${stock.units} unit(s). Move or adjust the stock out first.`,
          );
        }
      }
      if (set.isActive === true && current.parentId) {
        const parentRow = await findLocation(exec, current.orgId, current.parentId, 'share');
        if (parentRow && !parentRow.isActive) {
          throw ruleViolation(
            ErrorCode.INVALID_HIERARCHY,
            'body.isActive',
            `Parent ${parentRow.code} is inactive. Reactivate it first.`,
          );
        }
      }

      const row = await updateLocation(exec, current.orgId, current.id, set);
      await auditUpdated(exec, ctx, 'location', row, changes, source);
      return { row, changed: true };
    },
  };
}

export type LocationService = ResourceService<
  Location,
  CreateLocation,
  UpdateLocation,
  LocationListQuery
>;

export function createLocationService(db: Db): LocationService {
  const ops = locationOps();

  async function view(exec: DbExecutor, orgId: string, id: string): Promise<Location> {
    const row = await findLocationView(exec, orgId, id);
    if (!row) throw notFound('Location');
    return toLocation(row);
  }

  return {
    async list(ctx, query): Promise<ListResponse<Location>> {
      const rows = await listLocations(db, tenantOf(ctx).orgId, {
        ...query,
        cursor: decodeCursor(query.cursor),
      });
      return toPage(rows.map(toLocation), query.limit, (l) => ({ code: l.code, id: l.id }));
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
      ctx.log.info({ locationId: created.id, code: created.code }, 'location created');
      return created;
    },

    update(ctx, id, { version, ...patch }) {
      const { orgId } = tenantOf(ctx);
      return withTx(db, async (tx) => {
        const current = await findLocation(tx, orgId, id, 'update');
        if (!current) throw notFound('Location');
        assertVersion('Location', current.version, version);
        await ops.update(tx, ctx, current, patch, 'api');
        return view(tx, orgId, id);
      });
    },
  };
}
