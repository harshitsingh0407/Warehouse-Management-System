import express from 'express';
import { pinoHttp } from 'pino-http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BusinessRuleError, ConflictError } from '../lib/errors.js';
import { silentLogger } from '../test/helpers.js';
import { errorHandler } from './error-handler.js';
import { validate, validated } from './validate.js';

/** A tiny app with throwaway routes, to exercise the error pipeline in isolation. */
function appWithRoutes(register: (app: express.Express) => void) {
  const app = express();
  app.use(pinoHttp({ logger: silentLogger }));
  app.use(express.json());
  register(app);
  app.use(errorHandler);
  return app;
}

describe('errorHandler', () => {
  it('maps a thrown BusinessRuleError to 422 problem+json with its code', async () => {
    const app = appWithRoutes((a) =>
      a.post('/asns/:id/receive', () => {
        throw new BusinessRuleError('ASN_INVALID_STATE', { detail: 'ASN is CLOSED' });
      }),
    );

    const res = await request(app).post('/asns/1/receive');

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      status: 422,
      code: 'ASN_INVALID_STATE',
      detail: 'ASN is CLOSED',
      type: 'https://wms.local/problems/asn-invalid-state',
      instance: '/asns/1/receive',
    });
  });

  it('catches rejected promises from async handlers (Express 5)', async () => {
    const app = appWithRoutes((a) =>
      a.get('/x', async () => {
        await Promise.resolve();
        throw new ConflictError('INVENTORY_INSUFFICIENT');
      }),
    );

    const res = await request(app).get('/x');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVENTORY_INSUFFICIENT');
  });

  it('hides unexpected errors: generic 500, no stack, no internal message', async () => {
    const app = appWithRoutes((a) =>
      a.get('/boom', () => {
        throw new Error('secret internal detail: password=hunter2');
      }),
    );

    const res = await request(app).get('/boom');

    expect(res.status).toBe(500);
    expect(res.body.code).toBe('INTERNAL_ERROR');
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('hunter2');
    expect(raw).not.toContain('at ');
  });

  it('translates a Postgres unique violation (23505) into 409 UNIQUE_VIOLATION', async () => {
    const app = appWithRoutes((a) =>
      a.post('/items', () => {
        throw Object.assign(new Error('duplicate key'), {
          code: '23505',
          constraint: 'items_sku_uq',
        });
      }),
    );

    const res = await request(app).post('/items');

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('UNIQUE_VIOLATION');
    expect(JSON.stringify(res.body)).not.toContain('items_sku_uq'); // constraint names stay internal
  });
});

describe('errorHandler: transient failures and bad bodies (Phase 10)', () => {
  const thrower = (err: unknown) =>
    appWithRoutes((a) =>
      a.post('/x', () => {
        throw err;
      }),
    );
  const pgError = (code: string) => Object.assign(new Error('pg says no'), { code });
  /** Drizzle wraps the driver error: the pg error is the `cause`. */
  const wrapped = (cause: unknown) => new Error('Failed query: select 1', { cause });

  it.each([
    ['statement timeout 57014', wrapped(pgError('57014')), 'DATABASE_TIMEOUT', '5'],
    ['deadlock 40P01', wrapped(pgError('40P01')), 'TRANSIENT_CONFLICT', '1'],
    ['serialization 40001', pgError('40001'), 'TRANSIENT_CONFLICT', '1'],
    ['connection failure 08006', pgError('08006'), 'SERVICE_UNAVAILABLE', '10'],
    ['too many connections 53300', pgError('53300'), 'SERVICE_UNAVAILABLE', '10'],
    ['server shutting down 57P01', pgError('57P01'), 'SERVICE_UNAVAILABLE', '10'],
    [
      'socket refused',
      wrapped(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })),
      'SERVICE_UNAVAILABLE',
      '10',
    ],
    [
      'pool timeout',
      new Error('timeout exceeded when trying to connect'),
      'SERVICE_UNAVAILABLE',
      '10',
    ],
  ])('%s → 503 %s with Retry-After', async (_name, err, code, retryAfter) => {
    const res = await request(thrower(err)).post('/x');
    expect(res.status).toBe(503);
    expect(res.body.code).toBe(code);
    expect(res.headers['retry-after']).toBe(retryAfter);
    expect(res.body.detail).toContain('Nothing was saved');
    expect(JSON.stringify(res.body)).not.toContain('pg says no');
  });

  it('a number too large for its column (22003) → 422 NUMBER_OUT_OF_RANGE, not 500', async () => {
    const res = await request(thrower(wrapped(pgError('22003')))).post('/x');
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('NUMBER_OUT_OF_RANGE');
    expect(res.body.detail).toContain('Nothing was saved');
  });

  it('a Postgres error that is neither constraint nor transient stays a generic 500', async () => {
    const res = await request(thrower(pgError('42P01'))).post('/x');
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('INTERNAL_ERROR');
  });

  it('malformed JSON → 400 MALFORMED_JSON', async () => {
    const app = appWithRoutes((a) => a.post('/x', (_req, res) => res.json({})));
    const res = await request(app).post('/x').set('Content-Type', 'application/json').send('{"a":');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MALFORMED_JSON');
  });

  it('a body over the limit → 413 PAYLOAD_TOO_LARGE', async () => {
    const app = express();
    app.use(pinoHttp({ logger: silentLogger }));
    app.use(express.json({ limit: '1kb' }));
    app.post('/x', (_req, res) => res.json({}));
    app.use(errorHandler);
    const res = await request(app)
      .post('/x')
      .send({ note: 'x'.repeat(2_000) });
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('validate middleware', () => {
  const Body = z.object({ sku: z.string().min(1), qty: z.coerce.number().int().positive() });
  const Params = z.object({ id: z.uuid() });

  const app = appWithRoutes((a) =>
    a.post('/asns/:id/lines', validate({ params: Params, body: Body }), (_req, res) => {
      res.status(201).json(validated<{ body: z.infer<typeof Body> }>(res).body);
    }),
  );

  it('passes parsed, coerced values to the controller', async () => {
    const res = await request(app)
      .post('/asns/0193f1d2-7c4e-7a00-8000-000000000001/lines')
      .send({ sku: 'SKU-100', qty: '9', extra: 'stripped' });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ sku: 'SKU-100', qty: 9 });
  });

  it('reports every invalid field at once as 400 VALIDATION_FAILED', async () => {
    const res = await request(app).post('/asns/not-a-uuid/lines').send({ sku: '', qty: -1 });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    const paths = (res.body.errors as { path: string }[]).map((e) => e.path).sort();
    expect(paths).toEqual(['body.qty', 'body.sku', 'params.id']);
  });
});
