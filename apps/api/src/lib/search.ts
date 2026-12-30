import { ilike, or, type AnyColumn, type SQL } from 'drizzle-orm';

/**
 * In LIKE patterns "%" means "anything" and "_" means "any one character". A user searching
 * for "A_01" means the literal text, so we escape them (and the escape character itself).
 * PostgreSQL's default LIKE escape character is the backslash.
 */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Case-insensitive "contains" search over a few columns: `code ILIKE '%drill%' OR name ILIKE …`.
 * Fine for master-data volumes (thousands of rows per tenant). At millions of rows this
 * becomes a pg_trgm GIN index or a search service; the API contract (`?q=`) stays the same.
 */
export function containsAny(q: string | undefined, columns: AnyColumn[]): SQL | undefined {
  if (!q) return undefined;
  const pattern = `%${escapeLike(q)}%`;
  return or(...columns.map((c) => ilike(c, pattern)));
}
