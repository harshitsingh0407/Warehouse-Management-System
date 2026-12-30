import { and, desc, eq, sql } from 'drizzle-orm';
import type { DbExecutor } from '../../db/client.js';
import { auditLog, users } from '../../db/schema/index.js';
import type { RequestContext } from '../../lib/request-context.js';

export interface AuditEntry {
  action: string;
  orgId?: string | null;
  actorUserId?: string | null;
  entityType?: string;
  entityId?: string;
  details?: Record<string, unknown>;
}

/**
 * Append one row to the audit log. Takes a DbExecutor so callers can write the audit row in
 * the SAME transaction as the change it describes: either both are saved or neither is.
 * An inventory adjustment without its audit row (or vice versa) can never happen.
 */
export async function recordAudit(
  exec: DbExecutor,
  ctx: Pick<RequestContext, 'requestId' | 'ip'>,
  entry: AuditEntry,
): Promise<void> {
  await exec.insert(auditLog).values({
    action: entry.action,
    orgId: entry.orgId ?? null,
    actorUserId: entry.actorUserId ?? null,
    entityType: entry.entityType ?? null,
    entityId: entry.entityId ?? null,
    details: entry.details ?? {},
    requestId: ctx.requestId ?? null,
    ip: ctx.ip ?? null,
  });
}

// ------------------------------------------------------------------ read side (Phase 10)

export interface AuditFilters {
  /** "inbound" matches inbound.*; "auth.login.failed" matches exactly that action. */
  action?: string | undefined;
  entityType?: string | undefined;
  entityId?: string | undefined;
  actorUserId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  cursor?: { createdAt: string; id: string } | undefined;
  limit: number;
}

export interface AuditRow {
  id: string;
  createdAt: Date;
  /** created_at as PostgreSQL text: microsecond precision for the cursor (handbook 03 §13.6). */
  createdAtText: string;
  action: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  entityType: string | null;
  entityId: string | null;
  requestId: string | null;
  ip: string | null;
  details: Record<string, unknown>;
}

/** Escape LIKE wildcards so "auth_x" can't match "authYx". */
const likePrefix = (s: string) => `${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * One organization's audit entries, newest first: ORDER BY created_at DESC, id DESC, served by
 * audit_log_org_created_idx. Keyset paging on (created_at, id). Always filtered by org_id:
 * failed logins for unknown emails (org_id NULL) are never shown to any tenant.
 */
export function listAudit(exec: DbExecutor, orgId: string, f: AuditFilters): Promise<AuditRow[]> {
  const a = auditLog;
  return exec
    .select({
      id: a.id,
      createdAt: a.createdAt,
      createdAtText: sql<string>`${a.createdAt}::text`,
      action: a.action,
      actorId: users.id,
      actorName: users.displayName,
      actorEmail: users.email,
      entityType: a.entityType,
      entityId: a.entityId,
      requestId: a.requestId,
      ip: a.ip,
      details: a.details,
    })
    .from(a)
    .leftJoin(users, eq(users.id, a.actorUserId))
    .where(
      and(
        eq(a.orgId, orgId),
        f.action
          ? sql`(${a.action} = ${f.action} OR ${a.action} LIKE ${likePrefix(`${f.action}.`)})`
          : undefined,
        f.entityType ? eq(a.entityType, f.entityType) : undefined,
        f.entityId ? eq(a.entityId, f.entityId) : undefined,
        f.actorUserId ? eq(a.actorUserId, f.actorUserId) : undefined,
        f.from ? sql`${a.createdAt} >= ${f.from}::timestamptz` : undefined,
        f.to ? sql`${a.createdAt} < ${f.to}::timestamptz` : undefined,
        f.cursor
          ? sql`(${a.createdAt}, ${a.id}) < (${f.cursor.createdAt}::timestamptz, ${f.cursor.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(a.createdAt), desc(a.id))
    .limit(f.limit + 1);
}
