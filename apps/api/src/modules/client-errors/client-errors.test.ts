import { Writable } from 'node:stream';
import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildTestApp, testConfig } from '../../test/helpers.js';
import { createTokenService } from '../auth/tokens.js';

function captureLogs() {
  const lines: Array<Record<string, unknown>> = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      for (const line of chunk.toString().split('\n').filter(Boolean)) lines.push(JSON.parse(line));
      done();
    },
  });
  return { logger: pino({ level: 'info' }, stream), lines };
}

const report = {
  kind: 'render',
  message: 'Cannot read properties of undefined',
  stack: 'TypeError: …\n    at AsnDetail (asn-detail-page.tsx:42)',
  path: '/inbound/0193f1d2-7c4e-7a00-8000-000000000001',
  release: '0.1.0',
};

describe('POST /api/v1/client-errors', () => {
  it('logs the report at warn with the request id and answers 204', async () => {
    const { logger, lines } = captureLogs();
    const res = await request(buildTestApp({ logger }))
      .post('/api/v1/client-errors')
      .set('X-Request-Id', 'browser-crash-1')
      .send(report);
    expect(res.status).toBe(204);
    const line = lines.find((l) => l.msg === 'client error: render');
    expect(line).toMatchObject({ level: 40, requestId: 'browser-crash-1', clientError: report });
    expect(line?.userId).toBeUndefined();
  });

  it('adds who reported it when a valid access token is sent; a bad token is ignored', async () => {
    const { logger, lines } = captureLogs();
    const { token } = await createTokenService(testConfig()).signAccessToken({
      userId: 'user-1',
      orgId: 'org-1',
      role: 'operator',
      sessionId: 's-1',
    });
    const app = buildTestApp({ logger });
    await request(app).post('/api/v1/client-errors').auth(token, { type: 'bearer' }).send(report);
    const bad = await request(app)
      .post('/api/v1/client-errors')
      .auth('not-a-token', { type: 'bearer' })
      .send(report);
    expect(bad.status).toBe(204);
    const reports = lines.filter((l) => l.msg === 'client error: render');
    expect(reports[0]).toMatchObject({ userId: 'user-1', orgId: 'org-1' });
    expect(reports[1]?.userId).toBeUndefined();
    expect(JSON.stringify(lines)).not.toContain(token);
  });

  it('rejects oversized or malformed reports with 400', async () => {
    const app = buildTestApp();
    const huge = await request(app)
      .post('/api/v1/client-errors')
      .send({ ...report, message: 'x'.repeat(5_000) });
    const wrongKind = await request(app)
      .post('/api/v1/client-errors')
      .send({ ...report, kind: 'hack' });
    expect(huge.status).toBe(400);
    expect(wrongKind.status).toBe(400);
  });

  it('drops reports over the per-IP limit silently (204, nothing logged)', async () => {
    const { logger, lines } = captureLogs();
    const app = buildTestApp({
      logger,
      config: testConfig({ CLIENT_ERROR_LIMIT_PER_MINUTE: '2' }),
    });
    for (let i = 0; i < 4; i++) {
      expect((await request(app).post('/api/v1/client-errors').send(report)).status).toBe(204);
    }
    expect(lines.filter((l) => l.msg === 'client error: render')).toHaveLength(2);
  });
});
