import { z } from 'zod';

/**
 * CSV import contract: POST /api/v1/imports/{resource}?dryRun=true  (body: text/csv)
 *
 * The whole file is validated and applied in ONE transaction: either every row is saved or
 * none is. A dry run executes everything and then rolls back, so it reports exactly what a
 * real import would do — including errors only the database can detect (ADR-0015).
 * Rows are upserted by code: new codes are created, existing ones updated.
 */
export const IMPORT_RESOURCES = ['warehouses', 'locations', 'items', 'partners'] as const;
export const ImportResourceSchema = z.enum(IMPORT_RESOURCES);
export type ImportResource = z.infer<typeof ImportResourceSchema>;

export const IMPORT_MAX_ROWS = 5000;

export interface ImportColumn {
  name: string;
  required: boolean;
  description: string;
  example: string;
}

/** Column definitions: the API parses by these headers, the web app offers them as a template. */
export const IMPORT_COLUMNS: Readonly<Record<ImportResource, readonly ImportColumn[]>> = {
  warehouses: [
    { name: 'code', required: true, description: 'Unique warehouse code', example: 'MAIN' },
    {
      name: 'name',
      required: true,
      description: 'Display name',
      example: 'Main Distribution Center',
    },
    {
      name: 'timezone',
      required: false,
      description: 'IANA time zone (default UTC)',
      example: 'Asia/Kolkata',
    },
  ],
  locations: [
    { name: 'warehouse', required: true, description: 'Warehouse code', example: 'MAIN' },
    {
      name: 'code',
      required: true,
      description: 'Location code, unique in the warehouse',
      example: 'A-01-02',
    },
    { name: 'name', required: false, description: 'Description', example: 'Aisle A-01, bin 2' },
    {
      name: 'kind',
      required: true,
      description: 'ZONE, AISLE, RACK, LEVEL or BIN',
      example: 'BIN',
    },
    {
      name: 'type',
      required: true,
      description: 'RECEIVING, STORAGE, STAGING, SHIPPING or QUARANTINE',
      example: 'STORAGE',
    },
    {
      name: 'parent',
      required: false,
      description: 'Parent location code (earlier row or existing)',
      example: 'A-01',
    },
  ],
  items: [
    { name: 'sku', required: true, description: 'Unique SKU code', example: 'SKU-100' },
    { name: 'name', required: true, description: 'Product name', example: 'Cordless Drill 18V' },
    {
      name: 'description',
      required: false,
      description: 'Longer description',
      example: 'Brushless, 2 batteries',
    },
    { name: 'uom', required: false, description: 'Unit of measure (EA)', example: 'EA' },
    { name: 'homeLocation', required: false, description: 'Home bin code', example: 'A-01-02' },
    {
      name: 'warehouse',
      required: false,
      description: 'Warehouse of the home bin, if codes repeat across warehouses',
      example: 'MAIN',
    },
    {
      name: 'barcodes',
      required: false,
      description: 'Barcodes separated by "|"',
      example: '8901234567894|SUP-77',
    },
  ],
  partners: [
    { name: 'type', required: true, description: 'SUPPLIER or CUSTOMER', example: 'SUPPLIER' },
    { name: 'code', required: true, description: 'Unique partner code', example: 'ACME-TOOLS' },
    { name: 'name', required: true, description: 'Company name', example: 'Acme Tools Ltd' },
    {
      name: 'email',
      required: false,
      description: 'Contact email',
      example: 'orders@acme.example.com',
    },
    { name: 'phone', required: false, description: 'Contact phone', example: '+91 80 5555 0100' },
    {
      name: 'addressLine1',
      required: false,
      description: 'Street address',
      example: '12 Industrial Estate',
    },
    { name: 'city', required: false, description: 'City', example: 'Bengaluru' },
    { name: 'postalCode', required: false, description: 'Postal code', example: '560058' },
    { name: 'country', required: false, description: 'ISO 2-letter country', example: 'IN' },
  ],
};

export const ImportRowErrorSchema = z.object({
  /** Line number in the file as a text editor shows it (header = line 1). */
  line: z.number().int(),
  field: z.string().nullable(),
  message: z.string(),
});
export type ImportRowError = z.infer<typeof ImportRowErrorSchema>;

export const ImportReportSchema = z.object({
  resource: ImportResourceSchema,
  dryRun: z.boolean(),
  /** True only when the rows were actually saved (not a dry run, no errors). */
  committed: z.boolean(),
  totalRows: z.number().int(),
  created: z.number().int(),
  updated: z.number().int(),
  unchanged: z.number().int(),
  errors: z.array(ImportRowErrorSchema),
});
export type ImportReport = z.infer<typeof ImportReportSchema>;
