import { Writable } from 'node:stream';
import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTokenService } from '../modules/auth/tokens.js';
import { buildTestApp, testConfig } from '../test/helpers.js';

/** Capture real JSON log lines in memory, to assert on what operators will actually see. */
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

describe('request logging', () => {
  it('every line of a request carries its requestId (the id returned to the client)', async () => {
    const { logger, lines } = captureLogs();
    const res = await request(buildTestApp({ logger }))
      .get('/api/v1/nope')
      .set('X-Request-Id', 'trace-abc-123');
    expect(res.body.requestId).toBe('trace-abc-123');

    const forRequest = lines.filter((l) => l.requestId === 'trace-abc-123');
    // the error handler's warn line AND the access line
    expect(forRequest.map((l) => l.msg)).toEqual(
      expect.arrayContaining([expect.stringContaining('GET /api/v1/nope 404')]),
    );
    expect(forRequest.length).toBeGreaterThanOrEqual(2);
  });

  it('adds userId/orgId to the access line of authenticated requests, and never the token', async () => {
    const { logger, lines } = captureLogs();
    const { token } = await createTokenService(testConfig()).signAccessToken({
      userId: 'user-1',
      orgId: 'org-1',
      role: 'viewer',
      sessionId: 's-1',
    });
    await request(buildTestApp({ logger }))
      .get('/api/v1/org/members') // viewer → 403 before any DB access
      .auth(token, { type: 'bearer' });

    const access = lines.find((l) => String(l.msg).startsWith('GET /api/v1/org/members'));
    expect(access).toMatchObject({
      userId: 'user-1',
      orgId: 'org-1',
      requestId: expect.any(String),
    });
    expect(JSON.stringify(lines)).not.toContain(token);
  });
});
