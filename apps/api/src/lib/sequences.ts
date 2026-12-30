import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../db/client.js';
import { orgSequences } from '../db/schema/index.js';

/**
 * Per-organization counters for generated document numbers (ADR-0023): CC-0001, CC-0002…
 *
 * One statement does "read, add one, write back" atomically:
 *
 *   INSERT INTO org_sequences (org_id, name, value) VALUES ($org, 'count', 1)
 *   ON CONFLICT (org_id, name) DO UPDATE SET value = org_sequences.value + 1
 *   RETURNING value
 *
 * The first call creates the row with 1; every later call adds 1. The row stays locked until
 * the caller's transaction ends, so two parallel callers get different numbers (the second
 * waits a few milliseconds). If the caller rolls back, the increment rolls back too, so numbers
 * have no gaps from failed requests (unlike a PostgreSQL SEQUENCE, which never rolls back).
 *
 * The cost of gap-free numbers is that callers of the SAME counter in the SAME organization run
 * one after another. For a few counts a day that is invisible; a counter used thousands of times
 * a second would use a SEQUENCE (gaps allowed) instead.
 */
export async function nextSequenceValue(
  exec: DbExecutor,
  orgId: string,
  name: string,
): Promise<number> {
  const [row] = await exec
    .insert(orgSequences)
    .values({ orgId, name, value: 1 })
    .onConflictDoUpdate({
      target: [orgSequences.orgId, orgSequences.name],
      set: { value: sql`${orgSequences.value} + 1` },
    })
    .returning({ value: orgSequences.value });
  return row!.value;
}

/** 7 → "CC-0007"; grows past four digits on its own (CC-12345). */
export function formatDocumentNumber(prefix: string, n: number): string {
  return `${prefix}-${String(n).padStart(4, '0')}`;
}
