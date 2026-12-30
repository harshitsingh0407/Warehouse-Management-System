import { describe, expect, it } from 'vitest';
import { HealthResponseSchema } from './health.js';

describe('HealthResponseSchema', () => {
  const valid = {
    status: 'ok',
    service: 'wms-api',
    version: '0.1.0',
    environment: 'test',
    uptimeSeconds: 12.5,
    timestamp: '2026-12-27T10:00:00.000Z',
    checks: { database: { status: 'up', latencyMs: 3 } },
  };

  it('accepts a valid health payload', () => {
    expect(HealthResponseSchema.parse(valid)).toEqual(valid);
  });

  it('rejects an unknown status value', () => {
    const result = HealthResponseSchema.safeParse({ ...valid, status: 'fine' });
    expect(result.success).toBe(false);
  });
});
