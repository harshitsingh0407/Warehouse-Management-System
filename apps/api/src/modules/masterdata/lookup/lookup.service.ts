import {
  LOOKUP_TYPES,
  parseScannedCode,
  type LookupMatch,
  type LookupQuery,
  type LookupResponse,
  type LookupType,
} from '@wms/shared';
import type { Db } from '../../../db/client.js';
import { ValidationError } from '../../../lib/errors.js';
import type { RequestContext } from '../../../lib/request-context.js';
import { tenantOf } from '../../../lib/guards.js';
import {
  itemsByBarcode,
  itemsBySku,
  locationsByCode,
  partnersByCode,
  warehousesByCode,
} from './lookup.repository.js';

/**
 * "Scan or enter" (ADR-0008). The input is whatever a scanner or a person produced:
 *
 *   "loc:a-01-02 " → trim + upper-case → prefix LOC forces type=location → code "A-01-02"
 *   "8901234567894" → no prefix → search item SKUs, item barcodes, locations, warehouses,
 *                     partners → usually exactly one match
 *
 * The web app's scan field calls this on Enter; a camera scanner (Phase 8) or a hardware
 * scanner (which "types" the code and presses Enter) need no other API.
 */
const TYPE_ORDER: Record<LookupType, number> = { location: 0, item: 1, warehouse: 2, partner: 3 };

function titleCase(text: string): string {
  return text.charAt(0) + text.slice(1).toLowerCase();
}

export function createLookupService(db: Db) {
  return {
    async lookup(ctx: RequestContext, query: LookupQuery): Promise<LookupResponse> {
      const { orgId } = tenantOf(ctx);
      const { code, forcedType } = parseScannedCode(query.code);
      if (code === '') {
        throw new ValidationError([
          { path: 'query.code', message: 'Nothing to look up after the prefix' },
        ]);
      }

      // A label prefix narrows the search; if the caller ALSO restricted types and the prefix
      // isn't among them, the answer is simply "no match".
      let types: readonly LookupType[] = query.types ?? LOOKUP_TYPES;
      if (forcedType) types = types.includes(forcedType) ? [forcedType] : [];
      const want = (t: LookupType) => types.includes(t);
      const { mode, limit } = query;

      const [bySku, byBarcode, locs, whs, bps] = await Promise.all([
        want('item') ? itemsBySku(db, orgId, code, mode, limit) : [],
        want('item') ? itemsByBarcode(db, orgId, code, mode, limit) : [],
        want('location') ? locationsByCode(db, orgId, code, mode, limit) : [],
        want('warehouse') ? warehousesByCode(db, orgId, code, mode, limit) : [],
        want('partner') ? partnersByCode(db, orgId, code, mode, limit) : [],
      ]);

      const matches: LookupMatch[] = [
        ...locs.map((l) => ({
          type: 'location' as const,
          id: l.id,
          code: l.code,
          label: `${l.code} · ${l.name ?? `${titleCase(l.kind)} (${l.type.toLowerCase()})`}`,
          detail: `${l.warehouseCode} · ${l.path}`,
          isActive: l.isActive,
          matchedOn: 'code' as const,
        })),
        ...bySku.map((i) => ({
          type: 'item' as const,
          id: i.id,
          code: i.code,
          label: `${i.code} · ${i.name}`,
          detail: i.homeCode ? `Home bin ${i.homeCode}` : null,
          isActive: i.isActive,
          matchedOn: 'code' as const,
        })),
        ...byBarcode
          // An item found by SKU AND by barcode is listed once (the SKU match).
          .filter((b) => !bySku.some((i) => i.id === b.id))
          .map((b) => ({
            type: 'item' as const,
            id: b.id,
            code: b.code,
            label: `${b.code} · ${b.name}`,
            detail: `Barcode ${b.barcode}`,
            isActive: b.isActive,
            matchedOn: 'barcode' as const,
          })),
        ...whs.map((w) => ({
          type: 'warehouse' as const,
          id: w.id,
          code: w.code,
          label: `${w.code} · ${w.name}`,
          detail: w.timezone,
          isActive: w.isActive,
          matchedOn: 'code' as const,
        })),
        ...bps.map((p) => ({
          type: 'partner' as const,
          id: p.id,
          code: p.code,
          label: `${p.code} · ${p.name}`,
          detail: titleCase(p.type),
          isActive: p.isActive,
          matchedOn: 'code' as const,
        })),
      ];

      // Active records first, then by type, then by code: the most likely intent on top.
      matches.sort(
        (a, b) =>
          Number(b.isActive) - Number(a.isActive) ||
          TYPE_ORDER[a.type] - TYPE_ORDER[b.type] ||
          a.code.localeCompare(b.code),
      );

      ctx.log.debug({ code, mode, types, found: matches.length }, 'lookup');
      return { query: query.code, normalized: code, matches: matches.slice(0, limit) };
    },
  };
}

export type LookupService = ReturnType<typeof createLookupService>;
