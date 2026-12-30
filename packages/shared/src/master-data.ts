import { z } from 'zod';
import { ListQuerySchema, listResponseSchema } from './pagination.js';

/**
 * Master data contracts: warehouses, locations, items, partners.
 * Each entity has three schemas, used by BOTH the API (validation) and the web forms:
 *   XSchema        — what the API returns
 *   CreateXSchema  — POST body
 *   UpdateXSchema  — PATCH body: every field optional, plus the `version` the client last saw
 */

// ---------------------------------------------------------------- building blocks

/**
 * Business codes ("A-01-02", "SKU-100", "MAIN"): trimmed and UPPER-CASED on input, so
 * "a-01-02" typed on a phone and "A-01-02" printed on a label are the same code.
 * "/" is not allowed because location paths use it as a separator.
 */
export const CodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(1, 'Code is required')
  .max(40)
  .regex(/^[A-Z0-9][A-Z0-9._-]*$/, 'Use letters, digits, ".", "_" or "-" (no spaces)');

const NameSchema = z.string().trim().min(1, 'Name is required').max(200);

/** Forms send "" for an empty input; the API stores NULL. Accepts string | "" | null. */
const optionalText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().max(max).nullable(),
  );

/** Optimistic concurrency token (ADR-0013): starts at 1, +1 on every update. */
export const VersionSchema = z.number().int().positive();

const Timestamps = {
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
};

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
export const TimeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .refine(isValidTimeZone, 'Unknown time zone (use an IANA name such as "Asia/Kolkata")');

// ---------------------------------------------------------------- warehouses

export const WarehouseSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  /** Local time zone of the site: shift reports and "today" are computed in it. */
  timezone: z.string(),
  isActive: z.boolean(),
  version: VersionSchema,
  ...Timestamps,
});
export type Warehouse = z.infer<typeof WarehouseSchema>;

export const CreateWarehouseSchema = z.object({
  code: CodeSchema,
  name: NameSchema,
  timezone: TimeZoneSchema.default('UTC'),
});
export type CreateWarehouse = z.infer<typeof CreateWarehouseSchema>;

export const UpdateWarehouseSchema = z.object({
  version: VersionSchema,
  name: NameSchema.optional(),
  timezone: TimeZoneSchema.optional(),
  isActive: z.boolean().optional(),
});
export type UpdateWarehouse = z.infer<typeof UpdateWarehouseSchema>;

export const WarehouseListQuerySchema = ListQuerySchema;
export const WarehouseListResponseSchema = listResponseSchema(WarehouseSchema);

// ---------------------------------------------------------------- locations

/**
 * Structural level in the hierarchy Zone → Aisle → Rack → Level → Bin. Only BINs hold stock.
 * Levels may be skipped (a bin directly under an aisle is fine), but never reversed.
 */
export const LOCATION_KINDS = ['ZONE', 'AISLE', 'RACK', 'LEVEL', 'BIN'] as const;
export const LocationKindSchema = z.enum(LOCATION_KINDS);
export type LocationKind = z.infer<typeof LocationKindSchema>;

/** What the location is FOR. Drives putaway/picking rules in later phases. */
export const LOCATION_TYPES = [
  'RECEIVING',
  'STORAGE',
  'STAGING',
  'SHIPPING',
  'QUARANTINE',
] as const;
export const LocationTypeSchema = z.enum(LOCATION_TYPES);
export type LocationType = z.infer<typeof LocationTypeSchema>;

export const LocationSchema = z.object({
  id: z.uuid(),
  warehouseId: z.uuid(),
  warehouseCode: z.string(),
  parentId: z.uuid().nullable(),
  parentCode: z.string().nullable(),
  code: z.string(),
  name: z.string().nullable(),
  kind: LocationKindSchema,
  type: LocationTypeSchema,
  /** Codes from the root down, e.g. "A/A-01/A-01-02". Used for breadcrumbs and subtree queries. */
  path: z.string(),
  isActive: z.boolean(),
  version: VersionSchema,
  ...Timestamps,
});
export type Location = z.infer<typeof LocationSchema>;

/** Code, warehouse, parent and kind are fixed after creation (labels and paths depend on them). */
export const CreateLocationSchema = z.object({
  warehouseId: z.uuid('Choose a warehouse'),
  parentId: z.uuid().nullable().default(null),
  code: CodeSchema,
  name: optionalText(200).default(null),
  kind: LocationKindSchema,
  type: LocationTypeSchema,
});
export type CreateLocation = z.infer<typeof CreateLocationSchema>;

export const UpdateLocationSchema = z.object({
  version: VersionSchema,
  name: optionalText(200).optional(),
  type: LocationTypeSchema.optional(),
  isActive: z.boolean().optional(),
});
export type UpdateLocation = z.infer<typeof UpdateLocationSchema>;

export const LocationListQuerySchema = ListQuerySchema.extend({
  warehouseId: z.uuid().optional(),
  kind: LocationKindSchema.optional(),
  type: LocationTypeSchema.optional(),
});
export const LocationListResponseSchema = listResponseSchema(LocationSchema);

// ---------------------------------------------------------------- items

/** Barcodes (EAN/UPC/GTIN or supplier codes): letters/digits/dashes, stored upper-case. */
export const BarcodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{4,64}$/, 'Barcode: 4–64 letters, digits or "-"');

/** v1 tracks everything in EACH; the column exists so UoM conversion can be added later. */
export const UOMS = ['EA'] as const;

export const ItemSchema = z.object({
  id: z.uuid(),
  sku: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  uom: z.enum(UOMS),
  homeLocation: z.object({ id: z.uuid(), code: z.string(), warehouseCode: z.string() }).nullable(),
  barcodes: z.array(z.string()),
  isActive: z.boolean(),
  version: VersionSchema,
  ...Timestamps,
});
export type Item = z.infer<typeof ItemSchema>;

const BarcodeListSchema = z
  .array(BarcodeSchema)
  .max(10)
  .refine((list) => new Set(list).size === list.length, 'Barcodes must be unique');

export const CreateItemSchema = z.object({
  sku: CodeSchema,
  name: NameSchema,
  description: optionalText(2000).default(null),
  uom: z.enum(UOMS).default('EA'),
  /** Default storage bin; putaway suggests it first (Phase 5). */
  homeLocationId: z.uuid().nullable().default(null),
  barcodes: BarcodeListSchema.default([]),
});
export type CreateItem = z.infer<typeof CreateItemSchema>;

export const UpdateItemSchema = z.object({
  version: VersionSchema,
  name: NameSchema.optional(),
  description: optionalText(2000).optional(),
  homeLocationId: z.uuid().nullable().optional(),
  /** Replaces the whole set when present. */
  barcodes: BarcodeListSchema.optional(),
  isActive: z.boolean().optional(),
});
export type UpdateItem = z.infer<typeof UpdateItemSchema>;

export const ItemListQuerySchema = ListQuerySchema;
export const ItemListResponseSchema = listResponseSchema(ItemSchema);

// ---------------------------------------------------------------- partners

/** One table for both sides of the business: who ships to us, who we ship to. */
export const PARTNER_TYPES = ['SUPPLIER', 'CUSTOMER'] as const;
export const PartnerTypeSchema = z.enum(PARTNER_TYPES);
export type PartnerType = z.infer<typeof PartnerTypeSchema>;

const CountrySchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Use a 2-letter ISO country code, e.g. IN')
    .nullable(),
);
const EmailSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.email('Enter a valid email address').max(254).nullable(),
);

const PartnerFields = {
  name: NameSchema,
  email: EmailSchema,
  phone: optionalText(40),
  addressLine1: optionalText(200),
  city: optionalText(100),
  postalCode: optionalText(20),
  country: CountrySchema,
};

export const PartnerSchema = z.object({
  id: z.uuid(),
  type: PartnerTypeSchema,
  code: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  addressLine1: z.string().nullable(),
  city: z.string().nullable(),
  postalCode: z.string().nullable(),
  country: z.string().nullable(),
  isActive: z.boolean(),
  version: VersionSchema,
  ...Timestamps,
});
export type Partner = z.infer<typeof PartnerSchema>;

export const CreatePartnerSchema = z.object({
  type: PartnerTypeSchema,
  code: CodeSchema,
  name: PartnerFields.name,
  email: PartnerFields.email.default(null),
  phone: PartnerFields.phone.default(null),
  addressLine1: PartnerFields.addressLine1.default(null),
  city: PartnerFields.city.default(null),
  postalCode: PartnerFields.postalCode.default(null),
  country: PartnerFields.country.default(null),
});
export type CreatePartner = z.infer<typeof CreatePartnerSchema>;

export const UpdatePartnerSchema = z.object({
  version: VersionSchema,
  name: PartnerFields.name.optional(),
  email: PartnerFields.email.optional(),
  phone: PartnerFields.phone.optional(),
  addressLine1: PartnerFields.addressLine1.optional(),
  city: PartnerFields.city.optional(),
  postalCode: PartnerFields.postalCode.optional(),
  country: PartnerFields.country.optional(),
  isActive: z.boolean().optional(),
});
export type UpdatePartner = z.infer<typeof UpdatePartnerSchema>;

export const PartnerListQuerySchema = ListQuerySchema.extend({
  type: PartnerTypeSchema.optional(),
});
export const PartnerListResponseSchema = listResponseSchema(PartnerSchema);
