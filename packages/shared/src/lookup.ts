import { z } from 'zod';

/**
 * "Scan or enter" lookup (ADR-0008): GET /api/v1/lookup?code=A-01-02
 *
 * Whatever an operator scans or types — a bin label, an item barcode, a SKU, a supplier code —
 * the server resolves it to the record(s) it identifies. A label may carry a type prefix to
 * remove ambiguity: "LOC:A-01-02", "ITEM:SKU-100", "WH:MAIN", "BP:ACME-TOOLS".
 */
export const LOOKUP_TYPES = ['item', 'location', 'warehouse', 'partner'] as const;
export const LookupTypeSchema = z.enum(LOOKUP_TYPES);
export type LookupType = z.infer<typeof LookupTypeSchema>;

/** Prefixes printed on our QR labels → the type they force. */
export const LOOKUP_PREFIXES: Readonly<Record<string, LookupType>> = {
  LOC: 'location',
  ITEM: 'item',
  WH: 'warehouse',
  BP: 'partner',
};

export const LookupQuerySchema = z.object({
  code: z.string().trim().min(1, 'Enter or scan a code').max(128),
  /** Restrict to some types: "location" or "item,location". */
  types: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((s) => s.trim()) : undefined))
    .pipe(z.array(LookupTypeSchema).min(1).optional()),
  /** exact = scanning (one code → its record); prefix = typeahead suggestions while typing. */
  mode: z.enum(['exact', 'prefix']).default('exact'),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});
export type LookupQuery = z.infer<typeof LookupQuerySchema>;

export const LookupMatchSchema = z.object({
  type: LookupTypeSchema,
  id: z.uuid(),
  code: z.string(),
  /** Human-readable one-liner, e.g. "A-01-02 · Storage bin". */
  label: z.string(),
  /** Extra context, e.g. "MAIN · A/A-01/A-01-02". */
  detail: z.string().nullable(),
  isActive: z.boolean(),
  /** Which field matched: an item can be found by SKU or by one of its barcodes. */
  matchedOn: z.enum(['code', 'barcode']),
});
export type LookupMatch = z.infer<typeof LookupMatchSchema>;

export const LookupResponseSchema = z.object({
  query: z.string(),
  /** The code actually searched for (trimmed, upper-cased, prefix removed). */
  normalized: z.string(),
  matches: z.array(LookupMatchSchema),
});
export type LookupResponse = z.infer<typeof LookupResponseSchema>;

/** Split an optional "PREFIX:" off a scanned value and normalise the rest. */
export function parseScannedCode(raw: string): { code: string; forcedType?: LookupType } {
  const value = raw.trim().toUpperCase();
  const colon = value.indexOf(':');
  if (colon > 0) {
    const forced = LOOKUP_PREFIXES[value.slice(0, colon)];
    if (forced) return { code: value.slice(colon + 1).trim(), forcedType: forced };
  }
  return { code: value };
}

/** The text encoded in a QR label for a record: prefix + code, e.g. "LOC:A-01-02". */
export function labelPayload(type: LookupType, code: string): string {
  const prefix = Object.entries(LOOKUP_PREFIXES).find(([, t]) => t === type)?.[0];
  return prefix ? `${prefix}:${code}` : code;
}
