import type { AuditEntry, AuditListQuery, AuditListResponse } from '@wms/shared';
import type { Db } from '../../db/client.js';
import { ValidationError } from '../../lib/errors.js';
import { iso, tenantOf } from '../../lib/guards.js';
import { decodeCursor, encodeCursor } from '../../lib/keyset.js';
import type { RequestContext } from '../../lib/request-context.js';
import { listAudit, type AuditRow } from './audit.repository.js';

/**
 * Audit log, read side (Phase 10). Read-only: the table is append-only (a trigger refuses
 * UPDATE and DELETE), so there is nothing to edit here, by design.
 */
export interface AuditService {
  list(ctx: RequestContext, query: AuditListQuery): Promise<AuditListResponse>;
}

/** Cursor = (created_at text, id). A malformed time is a 400, never a SQL cast error (500). */
function decodeAuditCursor(raw: string | undefined) {
  const c = decodeCursor(raw);
  if (!c) return undefined;
  if (Number.isNaN(Date.parse(c.code))) {
    throw new ValidationError([{ path: 'query.cursor', message: 'Invalid cursor' }]);
  }
  return { createdAt: c.code, id: c.id };
}

function toEntry(row: AuditRow): AuditEntry {
  return {
    id: row.id,
    createdAt: iso(row.createdAt),
    action: row.action,
    actor:
      row.actorId && row.actorName && row.actorEmail
        ? { id: row.actorId, name: row.actorName, email: row.actorEmail }
        : null,
    entityType: row.entityType,
    entityId: row.entityId,
    requestId: row.requestId,
    ip: row.ip,
    details: row.details,
  };
}

export function createAuditService(db: Db): AuditService {
  return {
    async list(ctx, query) {
      const { orgId } = tenantOf(ctx);
      const rows = await listAudit(db, orgId, {
        action: query.action,
        entityType: query.entityType,
        entityId: query.entityId,
        actorUserId: query.actorUserId,
        from: query.from,
        to: query.to,
        cursor: decodeAuditCursor(query.cursor),
        limit: query.limit,
      });
      const hasMore = rows.length > query.limit;
      const page = hasMore ? rows.slice(0, query.limit) : rows;
      const last = page.at(-1);
      return {
        data: page.map(toEntry),
        page: {
          limit: query.limit,
          nextCursor:
            hasMore && last ? encodeCursor({ code: last.createdAtText, id: last.id }) : null,
        },
      };
    },
  };
}
