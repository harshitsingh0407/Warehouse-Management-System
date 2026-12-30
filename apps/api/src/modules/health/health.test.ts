import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { HealthResponseSchema, ProblemDetailsSchema } from '@wms/shared';
import { buildTestApp, testConfig } from '../../test/helpers.js';

describe('health endpoints', () => {
  it('GET /health/live → 200 without touching the database', async () => {
    let pinged = false;
    const app = buildTestApp({
      pingDatabase: () => {
        pinged = true;
        return Promise.resolve();
      },
    });

    const res = await request(app).get('/health/live');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(pinged).toBe(false);
  });

  it('GET /health/ready → 200 and a contract-valid body when the DB is up', async () => {
    const res = await request(buildTestApp()).get('/health/ready');

    expect(res.status).toBe(200);
    const body = HealthResponseSchema.parse(res.body); // contract check against @wms/shared
    expect(body.status).toBe('ok');
    expect(body.checks.database.status).toBe('up');
    expect(body.version).toBe('0.1.0-test');
  });

  it('GET /health/ready → 503 when the DB is down, without leaking connection details', async () => {
    const app = buildTestApp({
      pingDatabase: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5432')),
    });

    const res = await request(app).get('/health/ready');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
    expect(res.body.checks.database).toMatchObject({
      status: 'down',
      error: 'connect ECONNREFUSED 127.0.0.1:5432',
    });
    expect(JSON.stringify(res.body)).not.toContain('postgres://');
  });

  it('in production, hides the raw DB error (it can reveal user names / hosts)', async () => {
    const app = buildTestApp({
      config: testConfig({ NODE_ENV: 'production' }),
      pingDatabase: () =>
        Promise.reject(new Error('password authentication failed for user "wms_app"')),
    });

    const res = await request(app).get('/health/ready');

    expect(res.status).toBe(503);
    expect(res.body.checks.database.error).toBe('unavailable');
    expect(JSON.stringify(res.body)).not.toContain('wms_app');
  });

  it('GET /health/ready reports down when the DB hangs longer than the timeout', async () => {
    const app = buildTestApp({
      config: testConfig({ HEALTH_CHECK_TIMEOUT_MS: '100' }),
      pingDatabase: () => new Promise(() => {}), // never resolves
    });

    const res = await request(app).get('/health/ready');

    expect(res.status).toBe(503);
    expect(res.body.checks.database.error).toMatch(/timed out/);
  });

  it('GET /api/v1/health → always 200; status reflects the DB', async () => {
    const app = buildTestApp({ pingDatabase: () => Promise.reject(new Error('down')) });

    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(HealthResponseSchema.parse(res.body).status).toBe('degraded');
  });
});

describe('cross-cutting HTTP behaviour', () => {
  it('generates an X-Request-Id, or reuses a safe incoming one', async () => {
    const app = buildTestApp();

    const generated = await request(app).get('/health/live');
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);

    const reused = await request(app).get('/health/live').set('X-Request-Id', 'client-abc-12345');
    expect(reused.headers['x-request-id']).toBe('client-abc-12345');

    // Spaces / markup are not allowed in our ids (log-injection protection) → replaced.
    const unsafe = await request(app)
      .get('/health/live')
      .set('X-Request-Id', 'bad id <script>INJECTED');
    expect(unsafe.headers['x-request-id']).not.toContain('INJECTED');
    expect(unsafe.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('unknown route → 404 problem+json with a stable code and the requestId', async () => {
    const res = await request(buildTestApp()).get('/api/v1/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    const problem = ProblemDetailsSchema.parse(res.body);
    expect(problem.code).toBe('ROUTE_NOT_FOUND');
    expect(problem.requestId).toBe(res.headers['x-request-id']);
  });

  it('malformed JSON body → 400 MALFORMED_JSON (not 500)', async () => {
    const res = await request(buildTestApp())
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{"broken":');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('MALFORMED_JSON');
  });

  it('sets security headers and hides the framework', async () => {
    const res = await request(buildTestApp()).get('/health/live');

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('rate limits /api/v1 and answers 429 problem+json', async () => {
    const app = buildTestApp({ config: testConfig({ RATE_LIMIT_PER_MINUTE: '2' }) });

    await request(app).get('/api/v1/health');
    await request(app).get('/api/v1/health');
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(429);
    expect(res.body.code).toBe('RATE_LIMITED');
    expect(res.headers['retry-after']).toBe('60');
  });
});
