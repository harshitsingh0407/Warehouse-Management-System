import { describe, expect, it } from 'vitest';
import { translatePgError } from './pg-errors.js';

describe('translatePgError', () => {
  it.each([
    ['23505', 'UNIQUE_VIOLATION'],
    ['23503', 'FOREIGN_KEY_VIOLATION'],
    ['23514', 'CHECK_VIOLATION'],
  ])('maps SQLSTATE %s to 409 %s', (code, expected) => {
    const err = translatePgError({ code, constraint: 'c' });
    expect(err?.status).toBe(409);
    expect(err?.code).toBe(expected);
  });

  it('unwraps an ORM error whose cause is the Postgres error', () => {
    const wrapped = new Error('Failed query: insert …', {
      cause: { code: '23505', constraint: 'c' },
    });
    expect(translatePgError(wrapped)?.code).toBe('UNIQUE_VIOLATION');
  });

  it('ignores non-Postgres errors and unknown codes', () => {
    expect(translatePgError(new Error('x'))).toBeUndefined();
    expect(translatePgError({ code: 'ECONNREFUSED' })).toBeUndefined();
    expect(translatePgError({ code: '42P01' })).toBeUndefined(); // undefined_table → real bug → 500
  });
});
