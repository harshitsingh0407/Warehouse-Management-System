import { z } from 'zod';

/**
 * List contract shared by every list endpoint (conventions §5):
 *
 *   GET /api/v1/items?q=drill&limit=25&cursor=<opaque>
 *   → { data: [...], page: { limit: 25, nextCursor: "<opaque>" | null } }
 *
 * Keyset ("cursor") pagination, not OFFSET: the server returns an opaque cursor pointing just
 * after the last row; the next request continues from there. Page 1,000 costs the same as page 1,
 * and rows inserted meanwhile don't shift pages (ADR-0014).
 */
export const BooleanQuerySchema = z.enum(['true', 'false']).transform((v) => v === 'true');

export const ListQuerySchema = z.object({
  /** Free-text search over code and name (case-insensitive, "contains"). */
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(500).optional(),
  /** Omitted = active and inactive. */
  isActive: BooleanQuerySchema.optional(),
});
export type ListQuery = z.infer<typeof ListQuerySchema>;

export const PageSchema = z.object({
  limit: z.number().int(),
  nextCursor: z.string().nullable(),
});
export type Page = z.infer<typeof PageSchema>;

export function listResponseSchema<T extends z.ZodType>(item: T) {
  return z.object({ data: z.array(item), page: PageSchema });
}
export interface ListResponse<T> {
  data: T[];
  page: Page;
}
