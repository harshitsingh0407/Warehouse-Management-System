import { z } from 'zod';
import { listResponseSchema } from './pagination.js';

/**
 * Audit log, read side (Phase 10). The audit_log table has been written since Phase 2 (logins,
 * token reuse) and Phase 3–7 (master data, ASNs, orders, counts, task events). Managers and
 * admins (`audit:read`) can now browse it: who did what, when, from which request.
 */

/** Dotted action prefixes the screen offers as filters, e.g. "auth" matches "auth.login.failed". */
export const AUDIT_AREAS = [
  'auth',
  'org',
  'master-data',
  'import',
  'inbound',
  'outbound',
  'counts',
  'task',
] as const;
export type AuditArea = (typeof AUDIT_AREAS)[number];

export const AuditListQuerySchema = z.object({
  /** Action prefix ("inbound" → inbound.*) or a full action ("auth.login.failed"). */
  action: z
    .string()
    .trim()
    .max(80)
    .regex(/^[a-z][a-z0-9_.-]*$/, 'Use an action such as "auth" or "inbound.asn.closed"')
    .optional(),
  entityType: z.string().trim().max(40).optional(),
  entityId: z.string().trim().max(80).optional(),
  actorUserId: z.uuid().optional(),
  /** ISO timestamps; `to` is exclusive. */
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(500).optional(),
});
export type AuditListQuery = z.infer<typeof AuditListQuerySchema>;

export const AuditEntrySchema = z.object({
  id: z.uuid(),
  createdAt: z.string(),
  action: z.string(),
  actor: z.object({ id: z.uuid(), name: z.string(), email: z.string() }).nullable(),
  entityType: z.string().nullable(),
  entityId: z.string().nullable(),
  requestId: z.string().nullable(),
  ip: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const AuditListResponseSchema = listResponseSchema(AuditEntrySchema);
export type AuditListResponse = z.infer<typeof AuditListResponseSchema>;
