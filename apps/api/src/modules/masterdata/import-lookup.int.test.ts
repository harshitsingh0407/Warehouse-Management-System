import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { ImportReportSchema, LookupResponseSchema, ProblemDetailsSchema } from '@wms/shared';
import { auditLog, itemBarcodes, items, locations, warehouses } from '../../db/schema/index.js';
import {
  createIntegrationContext,
  createOrgWithUsers,
  signIn,
  TEST_DB_URL,
  truncateAll,
  type IntegrationContext,
} from '../../test/integration.js';

const WAREHOUSES_CSV = 'code,name,timezone\nMAIN,Main Distribution Center,Asia/Kolkata\n';
const LOCATIONS_CSV = [
  'warehouse,code,name,kind,type,parent',
  'MAIN,DOCK-01,Inbound dock,BIN,RECEIVING,',
  'MAIN,A,Zone A,ZONE,STORAGE,',
  'MAIN,A-01,"Aisle A-01, left",AISLE,STORAGE,A',
  'MAIN,A-01-02,,BIN,STORAGE,A-01',
].join('\n');
const ITEMS_CSV = [
  'sku,name,homeLocation,barcodes',
  'SKU-100,Cordless Drill 18V,A-01-02,8901234567894|SUP-77',
  'SKU-200,Impact Driver,,',
].join('\n');

describe.skipIf(!TEST_DB_URL)('CSV import and lookup (integration)', () => {
  let ctx: IntegrationContext;
  let app: ReturnType<IntegrationContext['app']>;
  let admin: string;
  let viewer: string;

  beforeAll(() => {
    ctx = createIntegrationContext();
  });

  beforeEach(async () => {
    app = ctx.app();
    await truncateAll(ctx.db);
    await createOrgWithUsers(ctx.db, 'ACME', [
      { email: 'admin@acme.test', role: 'admin' },
      { email: 'viewer@acme.test', role: 'viewer' },
    ]);
    [admin, viewer] = await Promise.all([
      signIn(app, 'admin@acme.test'),
      signIn(app, 'viewer@acme.test'),
    ]);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const importCsv = (resource: string, csv: string, dryRun = false, auth = admin) =>
    request(app)
      .post(`/api/v1/imports/${resource}?dryRun=${dryRun}`)
      .set('Authorization', auth)
      .set('Content-Type', 'text/csv')
      .send(csv);

  async function importAll() {
    for (const [resource, csv] of [
      ['warehouses', WAREHOUSES_CSV],
      ['locations', LOCATIONS_CSV],
      ['items', ITEMS_CSV],
    ] as const) {
      const res = await importCsv(resource, csv);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
  }

  describe('POST /imports/:resource', () => {
    it('a dry run reports what would happen and saves nothing', async () => {
      const res = await importCsv('warehouses', WAREHOUSES_CSV, true);
      expect(res.status).toBe(200);
      expect(ImportReportSchema.parse(res.body)).toMatchObject({
        dryRun: true,
        committed: false,
        totalRows: 1,
        created: 1,
        errors: [],
      });
      expect(await ctx.db.select().from(warehouses)).toHaveLength(0);
    });

    it('commits a whole hierarchy in one go (parents from earlier rows) and audits it', async () => {
      await importAll();
      const bin = await ctx.db.select().from(locations).where(eq(locations.code, 'A-01-02'));
      expect(bin[0]?.path).toBe('A/A-01/A-01-02');
      const aisle = await ctx.db.select().from(locations).where(eq(locations.code, 'A-01'));
      expect(aisle[0]?.name).toBe('Aisle A-01, left'); // quoted comma survived
      expect(await ctx.db.select().from(itemBarcodes)).toHaveLength(2);

      const actions = (await ctx.db.select().from(auditLog)).map((a) => a.action);
      expect(actions.filter((a) => a === 'import.completed')).toHaveLength(3);
      expect(actions.filter((a) => a === 'location.created')).toHaveLength(4);
    });

    it('re-importing the same file is idempotent ("unchanged"); changed rows are "updated"', async () => {
      await importAll();
      const same = ImportReportSchema.parse((await importCsv('items', ITEMS_CSV)).body);
      expect(same).toMatchObject({ created: 0, updated: 0, unchanged: 2 });

      const changed = ITEMS_CSV.replace('Impact Driver,,', 'Impact Driver 2,,4006381333931');
      const report = ImportReportSchema.parse((await importCsv('items', changed)).body);
      expect(report).toMatchObject({ created: 0, updated: 1, unchanged: 1 });
      const [driver] = await ctx.db.select().from(items).where(eq(items.sku, 'SKU-200'));
      expect(driver).toMatchObject({ name: 'Impact Driver 2', version: 2 });
    });

    it('collects EVERY row error, saves nothing, and answers 422 IMPORT_REJECTED', async () => {
      await importCsv('warehouses', WAREHOUSES_CSV);
      const bad = [
        'warehouse,code,name,kind,type,parent',
        'MAIN,A,Zone A,ZONE,STORAGE,',
        'MAIN,B-01,,AISLE,STORAGE,B', // parent B doesn't exist
        'NOPE,C,,ZONE,STORAGE,', // unknown warehouse
        'MAIN,bad code,,ZONE,STORAGE,', // invalid code
        'MAIN,X,,SHELF,STORAGE,', // invalid kind
      ].join('\n');

      const dry = ImportReportSchema.parse((await importCsv('locations', bad, true)).body);
      expect(dry.created).toBe(1);
      expect(dry.errors.map((e) => [e.line, e.field])).toEqual([
        [3, 'parent'],
        [4, 'warehouse'],
        [5, 'code'],
        [6, 'kind'],
      ]);

      const real = await importCsv('locations', bad);
      expect(real.status).toBe(422);
      const problem = ProblemDetailsSchema.parse(real.body);
      expect(problem.code).toBe('IMPORT_REJECTED');
      expect(problem.errors?.[0]?.path).toBe('line.3.parent');
      expect(await ctx.db.select().from(locations)).toHaveLength(0); // the good row was rolled back too
    });

    it('rejects a broken file before touching the database (400), wrong content type (415), viewers (403)', async () => {
      const header = await importCsv('warehouses', 'code,nmae\nMAIN,Main\n');
      expect(header.status).toBe(400);
      expect(header.body.errors.map((e: { message: string }) => e.message)).toEqual(
        expect.arrayContaining(['Unknown column "nmae".', 'Required column "name" is missing.']),
      );

      const ragged = await importCsv('warehouses', 'code,name\nMAIN,Main,extra\n');
      expect(ragged.status).toBe(400);

      const json = await request(app)
        .post('/api/v1/imports/warehouses')
        .set('Authorization', admin)
        .send({ code: 'MAIN' });
      expect(json.status).toBe(415);

      expect((await importCsv('warehouses', WAREHOUSES_CSV, false, viewer)).status).toBe(403);
      expect((await importCsv('pallets', WAREHOUSES_CSV)).status).toBe(400);
    });

    it('serves a template with the header and an example row', async () => {
      const res = await request(app)
        .get('/api/v1/imports/items/template')
        .set('Authorization', admin);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.text.split('\r\n')[0]).toBe(
        'sku,name,description,uom,homeLocation,warehouse,barcodes',
      );
    });
  });

  describe('GET /lookup', () => {
    const lookup = (qs: string, auth = viewer) =>
      request(app).get(`/api/v1/lookup?${qs}`).set('Authorization', auth);

    it('resolves a QR label with a prefix, a raw barcode, and a SKU', async () => {
      await importAll();

      const label = LookupResponseSchema.parse((await lookup('code=loc:a-01-02')).body);
      expect(label.normalized).toBe('A-01-02');
      expect(label.matches).toHaveLength(1);
      expect(label.matches[0]).toMatchObject({ type: 'location', detail: 'MAIN · A/A-01/A-01-02' });

      const barcode = LookupResponseSchema.parse((await lookup('code=8901234567894')).body);
      expect(barcode.matches[0]).toMatchObject({
        type: 'item',
        code: 'SKU-100',
        matchedOn: 'barcode',
      });

      const sku = LookupResponseSchema.parse((await lookup('code=SKU-100')).body);
      expect(sku.matches[0]).toMatchObject({
        type: 'item',
        matchedOn: 'code',
        detail: 'Home bin A-01-02',
      });
    });

    it('prefix mode suggests while typing; no match is an empty list, not an error', async () => {
      await importAll();
      const typing = LookupResponseSchema.parse(
        (await lookup('code=A-01&mode=prefix&types=location')).body,
      );
      expect(typing.matches.map((m) => m.code)).toEqual(['A-01', 'A-01-02']);

      const none = await lookup('code=NOTHING-HERE');
      expect(none.status).toBe(200);
      expect(none.body.matches).toEqual([]);

      // Prefix forces a type that was excluded → no match; nothing after the prefix → 400
      expect((await lookup('code=LOC:A-01-02&types=item')).body.matches).toEqual([]);
      expect((await lookup('code=LOC:')).status).toBe(400);
    });

    it('treats LIKE wildcards in the input literally', async () => {
      await importAll();
      const res = LookupResponseSchema.parse((await lookup('code=A_01&mode=prefix')).body);
      expect(res.matches).toEqual([]);
    });
  });
});
