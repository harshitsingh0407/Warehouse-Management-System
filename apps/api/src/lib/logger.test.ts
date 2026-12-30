import { describe, expect, it } from 'vitest';
import { serializeError } from './logger.js';

describe('serializeError (Phase 10)', () => {
  it('keeps message, stack and SQL text but drops bound parameters at any depth', () => {
    // The shape Drizzle throws: SQL + params on the outer error, the pg error as `cause`.
    const pg = Object.assign(new Error('duplicate key'), { code: '23505' });
    const drizzle = Object.assign(
      new Error('Failed query: select … where email = $1', { cause: pg }),
      {
        query: 'select * from users where email = $1',
        params: ['ada@example.com'],
      },
    );
    const nested = Object.assign(new Error('outer', { cause: drizzle }), {
      details: { parameters: ['refresh-token-hash'] },
    });

    const out = JSON.stringify(serializeError(nested));
    expect(out).not.toContain('ada@example.com');
    expect(out).not.toContain('refresh-token-hash');
    expect(out).toContain('outer');
    expect(out).toContain('[Redacted]');
    expect((serializeError(drizzle) as { query: string }).query).toBe(
      'select * from users where email = $1',
    );
    expect((serializeError(drizzle) as { stack: string }).stack).toContain('Failed query');
  });

  it('passes non-errors through', () => {
    expect(serializeError('plain')).toBe('plain');
  });
});
