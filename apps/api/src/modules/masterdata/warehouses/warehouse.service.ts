import type {
  CreateWarehouse,
  ListResponse,
  UpdateWarehouse,
  Warehouse,
  WarehouseListQuerySchema,
} from '@wms/shared';
import type { z } from 'zod';
import { withTx, type Db, type DbExecutor } from '../../../db/client.js';
import type { RequestContext } from '../../../lib/request-context.js';
import { auditCreated, auditUpdated } from '../common/audit.js';
import { diff } from '../common/diff.js';
import {
  assertVersion,
  duplicateError,
  iso,
  notFound,
  tenantOf,
  type ChangeSource,
} from '../../../lib/guards.js';
import { decodeCursor, toPage } from '../../../lib/keyset.js';
import type { ResourceService } from '../common/resource-routes.js';
import {
  findWarehouse,
  findWarehouseByCode,
  insertWarehouse,
  listWarehouses,
  updateWarehouse,
  type WarehouseRow,
} from './warehouse.repository.js';

type WarehouseListQuery = z.infer<typeof WarehouseListQuerySchema>;
export type WarehousePatch = Omit<UpdateWarehouse, 'version'>;

export function toWarehouse(row: WarehouseRow): Warehouse {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    timezone: row.timezone,
    isActive: row.isActive,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/**
 * Transaction-level operations. The HTTP service below wraps each in its own transaction;
 * the CSV import calls the SAME functions inside one big transaction (one row = one
 * savepoint), so an import applies exactly the rules a form does.
 */
export function warehouseOps() {
  return {
    findByCode(exec: DbExecutor, ctx: RequestContext, code: string, lock = false) {
      return findWarehouseByCode(exec, tenantOf(ctx).orgId, code, lock);
    },

    async create(
      exec: DbExecutor,
      ctx: RequestContext,
      input: CreateWarehouse,
      source: ChangeSource,
    ): Promise<WarehouseRow> {
      const { orgId } = tenantOf(ctx);
      let row: WarehouseRow;
      try {
        row = await insertWarehouse(exec, { orgId, ...input });
      } catch (err) {
        throw (
          duplicateError(
            err,
            'warehouses_org_code_uq',
            'body.code',
            `Warehouse code "${input.code}" is already in use.`,
          ) ?? err
        );
      }
      await auditCreated(exec, ctx, 'warehouse', row, input, source);
      return row;
    },

    /** `current` must have been read FOR UPDATE in this transaction. */
    async update(
      exec: DbExecutor,
      ctx: RequestContext,
      current: WarehouseRow,
      patch: WarehousePatch,
      source: ChangeSource,
    ): Promise<{ row: WarehouseRow; changed: boolean }> {
      const { set, changes } = diff(current, patch);
      if (Object.keys(changes).length === 0) return { row: current, changed: false };
      const row = await updateWarehouse(exec, current.orgId, current.id, set);
      await auditUpdated(exec, ctx, 'warehouse', row, changes, source);
      return { row, changed: true };
    },
  };
}

export type WarehouseService = ResourceService<
  Warehouse,
  CreateWarehouse,
  UpdateWarehouse,
  WarehouseListQuery
>;

export function createWarehouseService(db: Db): WarehouseService {
  const ops = warehouseOps();
  return {
    async list(ctx, query): Promise<ListResponse<Warehouse>> {
      const rows = await listWarehouses(db, tenantOf(ctx).orgId, {
        ...query,
        cursor: decodeCursor(query.cursor),
      });
      return toPage(rows.map(toWarehouse), query.limit, (w) => ({ code: w.code, id: w.id }));
    },

    async get(ctx, id) {
      const row = await findWarehouse(db, tenantOf(ctx).orgId, id);
      if (!row) throw notFound('Warehouse');
      return toWarehouse(row);
    },

    async create(ctx, input) {
      const row = await withTx(db, (tx) => ops.create(tx, ctx, input, 'api'));
      ctx.log.info({ warehouseId: row.id, code: row.code }, 'warehouse created');
      return toWarehouse(row);
    },

    async update(ctx, id, { version, ...patch }) {
      const row = await withTx(db, async (tx) => {
        const current = await findWarehouse(tx, tenantOf(ctx).orgId, id, true);
        if (!current) throw notFound('Warehouse');
        assertVersion('Warehouse', current.version, version);
        return (await ops.update(tx, ctx, current, patch, 'api')).row;
      });
      return toWarehouse(row);
    },
  };
}
