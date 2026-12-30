import { z } from 'zod';

/** Status of one dependency the API needs (today: the database). */
export const DependencyCheckSchema = z.object({
  status: z.enum(['up', 'down']),
  latencyMs: z.number().nonnegative().optional(),
  error: z.string().optional(),
});
export type DependencyCheck = z.infer<typeof DependencyCheckSchema>;

/**
 * Response of GET /api/v1/health (used by the web status page) and GET /health/ready
 * (used by Render / containers). `status` is "ok" only if every check is "up".
 */
export const HealthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  service: z.literal('wms-api'),
  version: z.string(),
  environment: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  timestamp: z.iso.datetime(),
  checks: z.object({
    database: DependencyCheckSchema,
  }),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

/** Response of GET /health/live: the process is running (no dependency checks). */
export const LivenessResponseSchema = z.object({
  status: z.literal('ok'),
});
export type LivenessResponse = z.infer<typeof LivenessResponseSchema>;
