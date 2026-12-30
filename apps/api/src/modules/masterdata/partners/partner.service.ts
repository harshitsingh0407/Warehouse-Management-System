import type {
  CreatePartner,
  ListResponse,
  Partner,
  PartnerListQuerySchema,
  UpdatePartner,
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
  findPartner,
  findPartnerByCode,
  insertPartner,
  listPartners,
  updatePartner,
  type PartnerRow,
} from './partner.repository.js';

type PartnerListQuery = z.infer<typeof PartnerListQuerySchema>;
export type PartnerPatch = Omit<UpdatePartner, 'version'>;

export function toPartner(row: PartnerRow): Partner {
  return {
    id: row.id,
    type: row.type,
    code: row.code,
    name: row.name,
    email: row.email,
    phone: row.phone,
    addressLine1: row.addressLine1,
    city: row.city,
    postalCode: row.postalCode,
    country: row.country,
    isActive: row.isActive,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export function partnerOps() {
  return {
    findByCode(exec: DbExecutor, ctx: RequestContext, code: string, lock = false) {
      return findPartnerByCode(exec, tenantOf(ctx).orgId, code, lock);
    },

    async create(
      exec: DbExecutor,
      ctx: RequestContext,
      input: CreatePartner,
      source: ChangeSource,
    ): Promise<PartnerRow> {
      const { orgId } = tenantOf(ctx);
      let row: PartnerRow;
      try {
        row = await insertPartner(exec, { orgId, ...input });
      } catch (err) {
        throw (
          duplicateError(
            err,
            'partners_org_code_uq',
            'body.code',
            `Partner code "${input.code}" is already in use.`,
          ) ?? err
        );
      }
      await auditCreated(exec, ctx, 'partner', row, input, source);
      return row;
    },

    /** `current` must have been read FOR UPDATE in this transaction. */
    async update(
      exec: DbExecutor,
      ctx: RequestContext,
      current: PartnerRow,
      patch: PartnerPatch,
      source: ChangeSource,
    ): Promise<{ row: PartnerRow; changed: boolean }> {
      const { set, changes } = diff(current, patch);
      if (Object.keys(changes).length === 0) return { row: current, changed: false };
      const row = await updatePartner(exec, current.orgId, current.id, set);
      await auditUpdated(exec, ctx, 'partner', row, changes, source);
      return { row, changed: true };
    },
  };
}

export type PartnerService = ResourceService<
  Partner,
  CreatePartner,
  UpdatePartner,
  PartnerListQuery
>;

export function createPartnerService(db: Db): PartnerService {
  const ops = partnerOps();
  return {
    async list(ctx, query): Promise<ListResponse<Partner>> {
      const rows = await listPartners(db, tenantOf(ctx).orgId, {
        ...query,
        cursor: decodeCursor(query.cursor),
      });
      return toPage(rows.map(toPartner), query.limit, (p) => ({ code: p.code, id: p.id }));
    },

    async get(ctx, id) {
      const row = await findPartner(db, tenantOf(ctx).orgId, id);
      if (!row) throw notFound('Partner');
      return toPartner(row);
    },

    async create(ctx, input) {
      const row = await withTx(db, (tx) => ops.create(tx, ctx, input, 'api'));
      ctx.log.info({ partnerId: row.id, code: row.code }, 'partner created');
      return toPartner(row);
    },

    async update(ctx, id, { version, ...patch }) {
      const row = await withTx(db, async (tx) => {
        const current = await findPartner(tx, tenantOf(ctx).orgId, id, true);
        if (!current) throw notFound('Partner');
        assertVersion('Partner', current.version, version);
        return (await ops.update(tx, ctx, current, patch, 'api')).row;
      });
      return toPartner(row);
    },
  };
}
