import { describe, expect, it } from 'vitest';
import { ConfigError, parseEnv } from './env.js';

describe('parseEnv', () => {
  const minimal = {
    DATABASE_URL: 'postgres://u:p@localhost:5432/wms_dev',
    JWT_ACCESS_SECRET: 'x'.repeat(32),
  };

  it('applies defaults and coerces types', () => {
    const config = parseEnv(minimal);
    expect(config.PORT).toBe(3000);
    expect(config.NODE_ENV).toBe('development');
    expect(config.CORS_ORIGIN).toEqual(['http://localhost:5173']);
  });

  it('splits a comma-separated CORS_ORIGIN list', () => {
    const config = parseEnv({ ...minimal, CORS_ORIGIN: 'http://a.test, http://b.test' });
    expect(config.CORS_ORIGIN).toEqual(['http://a.test', 'http://b.test']);
  });

  it('fails fast with every problem listed', () => {
    try {
      parseEnv({ PORT: 'abc', DATABASE_URL: 'mysql://nope' });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const { problems } = err as ConfigError;
      expect(problems.some((p) => p.startsWith('PORT'))).toBe(true);
      expect(problems.some((p) => p.startsWith('DATABASE_URL'))).toBe(true);
    }
  });

  it('requires DATABASE_URL', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it('rejects a missing, short or placeholder JWT secret', () => {
    const { JWT_ACCESS_SECRET: _omit, ...noSecret } = minimal;
    expect(() => parseEnv(noSecret)).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => parseEnv({ ...minimal, JWT_ACCESS_SECRET: 'short' })).toThrow(/at least 32/);
    expect(() =>
      parseEnv({ ...minimal, JWT_ACCESS_SECRET: 'CHANGE_ME_AT_LEAST_32_CHARS_xxxxxxxx' }),
    ).toThrow(/placeholder/);
  });

  it('converts ACCESS_TOKEN_TTL to seconds and rejects bad formats', () => {
    expect(parseEnv(minimal).ACCESS_TOKEN_TTL).toBe(900);
    expect(parseEnv({ ...minimal, ACCESS_TOKEN_TTL: '5m' }).ACCESS_TOKEN_TTL).toBe(300);
    expect(() => parseEnv({ ...minimal, ACCESS_TOKEN_TTL: '15 minutes' })).toThrow(
      /ACCESS_TOKEN_TTL/,
    );
  });

  it('defaults COOKIE_SECURE to true only in production', () => {
    expect(parseEnv(minimal).COOKIE_SECURE).toBe(false);
    expect(parseEnv({ ...minimal, NODE_ENV: 'production' }).COOKIE_SECURE).toBe(true);
    expect(
      parseEnv({ ...minimal, NODE_ENV: 'production', COOKIE_SECURE: 'false' }).COOKIE_SECURE,
    ).toBe(false);
  });
});
