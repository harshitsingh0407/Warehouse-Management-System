import type { DbExecutor } from '../../../db/client.js';
import type { RequestContext } from '../../../lib/request-context.js';
import { recordAudit } from '../../audit/audit.repository.js';
import type { Changes } from './diff.js';
import { tenantOf, type ChangeSource } from '../../../lib/guards.js';

/**
 * Audit helpers for master data. Written in the SAME transaction as the change, so a record
 * and its audit row are saved together or not at all.
 *
 *   warehouse.created  { code, source, values }
 *   warehouse.updated  { code, source, changes: { name: { from, to } } }
 */
export async function auditCreated(
  exec: DbExecutor,
  ctx: RequestContext,
  entity: string,
  record: { id: string; code: string },
  values: Record<string, unknown>,
  source: ChangeSource,
): Promise<void> {
  const { orgId, userId } = tenantOf(ctx);
  await recordAudit(exec, ctx, {
    action: `${entity}.created`,
    orgId,
    actorUserId: userId,
    entityType: entity,
    entityId: record.id,
    details: { code: record.code, source, values },
  });
}

export async function auditUpdated(
  exec: DbExecutor,
  ctx: RequestContext,
  entity: string,
  record: { id: string; code: string },
  changes: Changes,
  source: ChangeSource,
): Promise<void> {
  const { orgId, userId } = tenantOf(ctx);
  await recordAudit(exec, ctx, {
    action: `${entity}.updated`,
    orgId,
    actorUserId: userId,
    entityType: entity,
    entityId: record.id,
    details: { code: record.code, source, changes },
  });
}
