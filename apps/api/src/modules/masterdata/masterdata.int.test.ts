import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import {
  ItemSchema,
  LocationListResponseSchema,
  LocationSchema,
  ProblemDetailsSchema,
  WarehouseListResponseSchema,
  WarehouseSchema,
} from '@wms/shared';
import { auditLog, locations } from '../../db/schema/index.js';
import {
  createIntegrationContext,
  createOrgWithUsers,
  signIn,
  TEST_DB_URL,
  truncateAll,
  type IntegrationContext,
} from '../../test/integration.js';

/**
 * Master data end to end against the real wms_test database: HTTP → validation → service →
 * repository → PostgreSQL constraints → problem+json.
 */
describe.skipIf(!TEST_DB_URL)('master data (integration)', () => {
  let ctx: IntegrationContext;
  let app: ReturnType<IntegrationContext['app']>;
  let admin: string;
  let viewer: string;
  let otherAdmin: string;
  let orgId: string;

  beforeAll(() => {
    ctx = createIntegrationContext();
  });

  beforeEach(async () => {
    app = ctx.app(); // fresh app per test = fresh in-memory rate-limit counters
    await truncateAll(ctx.db);
    ({ orgId } = await createOrgWithUsers(ctx.db, 'ACME', [
      { email: 'admin@acme.test', role: 'admin' },
      { email: 'viewer@acme.test', role: 'viewer' },
    ]));
    await createOrgWithUsers(ctx.db, 'GLOBEX', [{ email: 'admin@globex.test', role: 'admin' }]);
    [admin, viewer, otherAdmin] = await Promise.all([
      signIn(app, 'admin@acme.test'),
      signIn(app, 'viewer@acme.test'),
      signIn(app, 'admin@globex.test'),
    ]);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const post = (path: string, body: object, auth = admin) =>
    request(app).post(`/api/v1${path}`).set('Authorization', auth).send(body);
  const patch = (path: string, body: object, auth = admin) =>
    request(app).patch(`/api/v1${path}`).set('Authorization', auth).send(body);
  const get = (path: string, auth = admin) =>
    request(app).get(`/api/v1${path}`).set('Authorization', auth);

  async function createWarehouse(code = 'MAIN', auth = admin) {
    const res = await post(
      '/warehouses',
      { code, name: `${code} site`, timezone: 'Asia/Kolkata' },
      auth,
    );
    expect(res.status).toBe(201);
    return WarehouseSchema.parse(res.body);
  }

  async function createLocation(body: object, auth = admin) {
    const res = await post('/locations', body, auth);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return LocationSchema.parse(res.body);
  }

  describe('warehouses', () => {
    it('creates (normalising the code), returns 201 + Location, and reads it back', async () => {
      const res = await post('/warehouses', { code: ' main ', name: 'Main DC' });
      expect(res.status).toBe(201);
      const body = WarehouseSchema.parse(res.body);
      expect(body).toMatchObject({ code: 'MAIN', timezone: 'UTC', isActive: true, version: 1 });
      expect(res.headers.location).toBe(`/api/v1/warehouses/${body.id}`);

      const again = await get(`/warehouses/${body.id}`);
      expect(again.status).toBe(200);
      expect(again.body).toEqual(body);
    });

    it('rejects a duplicate code with 409 DUPLICATE_CODE pointing at the field', async () => {
      await createWarehouse('MAIN');
      const res = await post('/warehouses', { code: 'main', name: 'Again' });
      expect(res.status).toBe(409);
      const problem = ProblemDetailsSchema.parse(res.body);
      expect(problem.code).toBe('DUPLICATE_CODE');
      expect(problem.errors?.[0]?.path).toBe('body.code');
    });

    it('validates input with the shared schema (400 with every field error)', async () => {
      const res = await post('/warehouses', { code: 'bad code!', name: '', timezone: 'Mars/Base' });
      expect(res.status).toBe(400);
      const paths = ProblemDetailsSchema.parse(res.body).errors?.map((e) => e.path);
      expect(paths).toEqual(expect.arrayContaining(['body.code', 'body.name', 'body.timezone']));
    });

    it('updates with optimistic concurrency: version bumps, stale version → 409, no-op keeps version', async () => {
      const wh = await createWarehouse();
      const ok = await patch(`/warehouses/${wh.id}`, { version: 1, name: 'Renamed' });
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ name: 'Renamed', version: 2 });

      const stale = await patch(`/warehouses/${wh.id}`, { version: 1, name: 'Lost update' });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('STALE_VERSION');

      const noop = await patch(`/warehouses/${wh.id}`, { version: 2, name: 'Renamed' });
      expect(noop.status).toBe(200);
      expect(noop.body.version).toBe(2);

      const audits = await ctx.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, wh.id), eq(auditLog.action, 'warehouse.updated')));
      expect(audits).toHaveLength(1);
      expect(audits[0]?.details).toMatchObject({
        source: 'api',
        changes: { name: { from: 'MAIN site', to: 'Renamed' } },
      });
    });

    it('enforces permissions: viewer reads but cannot write; anonymous gets 401', async () => {
      const wh = await createWarehouse();
      expect((await get(`/warehouses/${wh.id}`, viewer)).status).toBe(200);
      expect((await post('/warehouses', { code: 'X', name: 'X' }, viewer)).status).toBe(403);
      expect((await request(app).get('/api/v1/warehouses')).status).toBe(401);
    });

    it("isolates tenants: another org's record is a 404 and never listed", async () => {
      const wh = await createWarehouse('MAIN');
      await createWarehouse('MAIN', otherAdmin); // same code in another org is fine
      expect((await get(`/warehouses/${wh.id}`, otherAdmin)).status).toBe(404);
      expect(
        (await patch(`/warehouses/${wh.id}`, { version: 1, name: 'x' }, otherAdmin)).status,
      ).toBe(404);
      const list = WarehouseListResponseSchema.parse((await get('/warehouses', otherAdmin)).body);
      expect(list.data.map((w) => w.id)).not.toContain(wh.id);
    });

    it('paginates with an opaque cursor: no overlaps, no gaps, stable order', async () => {
      for (const code of ['E', 'A', 'D', 'B', 'C']) await createWarehouse(code);
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res = await get(`/warehouses?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
        const body = WarehouseListResponseSchema.parse(res.body);
        seen.push(...body.data.map((w) => w.code));
        cursor = body.page.nextCursor;
        pages++;
      } while (cursor);
      expect(seen).toEqual(['A', 'B', 'C', 'D', 'E']);
      expect(pages).toBe(3);

      expect((await get('/warehouses?cursor=not-a-cursor')).status).toBe(400);
      const search = WarehouseListResponseSchema.parse((await get('/warehouses?q=c%20s')).body);
      expect(search.data.map((w) => w.code)).toEqual(['C']); // "C site"
    });
  });

  describe('locations', () => {
    it('builds a hierarchy with materialised paths and enforces kind order', async () => {
      const wh = await createWarehouse();
      const zone = await createLocation({
        warehouseId: wh.id,
        code: 'A',
        kind: 'ZONE',
        type: 'STORAGE',
      });
      const aisle = await createLocation({
        warehouseId: wh.id,
        parentId: zone.id,
        code: 'A-01',
        kind: 'AISLE',
        type: 'STORAGE',
      });
      const bin = await createLocation({
        warehouseId: wh.id,
        parentId: aisle.id,
        code: 'a-01-02',
        kind: 'BIN',
        type: 'STORAGE',
      });
      expect(bin).toMatchObject({
        path: 'A/A-01/A-01-02',
        parentCode: 'A-01',
        warehouseCode: 'MAIN',
      });

      const inBin = await post('/locations', {
        warehouseId: wh.id,
        parentId: bin.id,
        code: 'X',
        kind: 'BIN',
        type: 'STORAGE',
      });
      expect(inBin.status).toBe(422);
      expect(inBin.body.code).toBe('INVALID_HIERARCHY');

      const filtered = LocationListResponseSchema.parse(
        (await get(`/locations?warehouseId=${wh.id}&kind=BIN`)).body,
      );
      expect(filtered.data.map((l) => l.code)).toEqual(['A-01-02']);
    });

    it('rejects a parent from another warehouse and a warehouse from another tenant', async () => {
      const main = await createWarehouse('MAIN');
      const north = await createWarehouse('NORTH');
      const zone = await createLocation({
        warehouseId: main.id,
        code: 'A',
        kind: 'ZONE',
        type: 'STORAGE',
      });
      const cross = await post('/locations', {
        warehouseId: north.id,
        parentId: zone.id,
        code: 'A-01',
        kind: 'AISLE',
        type: 'STORAGE',
      });
      expect(cross.status).toBe(422);
      expect(cross.body.code).toBe('INVALID_HIERARCHY');

      const foreign = await post(
        '/locations',
        { warehouseId: main.id, code: 'Z', kind: 'ZONE', type: 'STORAGE' },
        otherAdmin,
      );
      expect(foreign.status).toBe(422);
      expect(foreign.body.code).toBe('REFERENCE_NOT_FOUND');
    });

    it('allows the same code in two warehouses but not twice in one', async () => {
      const main = await createWarehouse('MAIN');
      const north = await createWarehouse('NORTH');
      await createLocation({
        warehouseId: main.id,
        code: 'DOCK-01',
        kind: 'BIN',
        type: 'RECEIVING',
      });
      await createLocation({
        warehouseId: north.id,
        code: 'DOCK-01',
        kind: 'BIN',
        type: 'RECEIVING',
      });
      const dup = await post('/locations', {
        warehouseId: main.id,
        code: 'DOCK-01',
        kind: 'BIN',
        type: 'RECEIVING',
      });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('DUPLICATE_CODE');
    });

    it('blocks deactivating a parent that still has active children', async () => {
      const wh = await createWarehouse();
      const zone = await createLocation({
        warehouseId: wh.id,
        code: 'A',
        kind: 'ZONE',
        type: 'STORAGE',
      });
      const bin = await createLocation({
        warehouseId: wh.id,
        parentId: zone.id,
        code: 'A-1',
        kind: 'BIN',
        type: 'STORAGE',
      });
      const blocked = await patch(`/locations/${zone.id}`, { version: 1, isActive: false });
      expect(blocked.status).toBe(422);
      expect(blocked.body.code).toBe('IN_USE');

      expect((await patch(`/locations/${bin.id}`, { version: 1, isActive: false })).status).toBe(
        200,
      );
      const done = await patch(`/locations/${zone.id}`, { version: 1, isActive: false });
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ isActive: false, version: 2 });
    });

    it('the database itself refuses a cross-tenant reference (composite foreign key)', async () => {
      const wh = await createWarehouse('MAIN', otherAdmin); // belongs to GLOBEX
      await expect(
        ctx.db.insert(locations).values({
          orgId, // ACME
          warehouseId: wh.id,
          code: 'HACK',
          kind: 'BIN',
          type: 'STORAGE',
          path: 'HACK',
        }),
      ).rejects.toMatchObject({ cause: { code: '23503', constraint: 'locations_warehouse_fk' } });
    });
  });

  describe('items and partners', () => {
    async function binSetup() {
      const wh = await createWarehouse();
      const zone = await createLocation({
        warehouseId: wh.id,
        code: 'A',
        kind: 'ZONE',
        type: 'STORAGE',
      });
      const bin = await createLocation({
        warehouseId: wh.id,
        parentId: zone.id,
        code: 'A-01-02',
        kind: 'BIN',
        type: 'STORAGE',
      });
      return { wh, zone, bin };
    }

    it('creates an item with barcodes and a home bin; rejects a non-bin home', async () => {
      const { zone, bin } = await binSetup();
      const res = await post('/items', {
        sku: 'sku-100',
        name: 'Cordless Drill 18V',
        homeLocationId: bin.id,
        barcodes: ['8901234567894', 'sup-77'],
      });
      expect(res.status).toBe(201);
      expect(ItemSchema.parse(res.body)).toMatchObject({
        sku: 'SKU-100',
        homeLocation: { code: 'A-01-02', warehouseCode: 'MAIN' },
        barcodes: ['8901234567894', 'SUP-77'],
      });

      const notBin = await post('/items', {
        sku: 'SKU-200',
        name: 'Driver',
        homeLocationId: zone.id,
      });
      expect(notBin.status).toBe(422);
      expect(notBin.body.errors[0].path).toBe('body.homeLocationId');
    });

    it('keeps barcodes unique per org and replaces the set on update', async () => {
      await binSetup();
      const first = ItemSchema.parse(
        (await post('/items', { sku: 'A1', name: 'A', barcodes: ['1111'] })).body,
      );
      const clash = await post('/items', { sku: 'B1', name: 'B', barcodes: ['1111'] });
      expect(clash.status).toBe(409);
      expect(clash.body.detail).toContain('A1');

      const updated = await patch(`/items/${first.id}`, { version: 1, barcodes: ['2222', '3333'] });
      expect(updated.status).toBe(200);
      expect(updated.body).toMatchObject({ barcodes: ['2222', '3333'], version: 2 });
      // Now 1111 is free again
      expect((await post('/items', { sku: 'B1', name: 'B', barcodes: ['1111'] })).status).toBe(201);
      // Searching by barcode finds the item
      const found = await get('/items?q=3333');
      expect(found.body.data.map((i: { sku: string }) => i.sku)).toEqual(['A1']);
    });

    it('creates partners and filters by type', async () => {
      const s = await post('/partners', {
        type: 'SUPPLIER',
        code: 'ACME-TOOLS',
        name: 'Acme Tools',
        email: '',
      });
      expect(s.status).toBe(201);
      expect(s.body.email).toBeNull(); // "" from a form is stored as NULL
      await post('/partners', {
        type: 'CUSTOMER',
        code: 'CUST-1',
        name: 'Customer',
        country: 'in',
      });
      const suppliers = await get('/partners?type=SUPPLIER');
      expect(suppliers.body.data.map((p: { code: string }) => p.code)).toEqual(['ACME-TOOLS']);
    });
  });
});
