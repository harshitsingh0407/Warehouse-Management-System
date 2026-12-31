import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { SignJWT } from 'jose';
import { buildTestApp, testConfig } from '../../test/helpers.js';
import { hashPassword, verifyPassword } from './password.js';
import { createTokenService, generateRefreshToken, hashRefreshToken } from './tokens.js';

/** Unit tests: no database. Token logic, password hashing and the route guards. */
const config = testConfig();

describe('access tokens', () => {
  const claims = { userId: 'u-1', orgId: 'o-1', role: 'operator' as const, sessionId: 's-1' };

  it('round-trips claims', async () => {
    const tokens = createTokenService(config);
    const { token, expiresIn } = await tokens.signAccessToken(claims);
    expect(expiresIn).toBe(900);
    await expect(tokens.verifyAccessToken(token)).resolves.toEqual({
      ...claims,
      mustChangePassword: false,
    });
  });

  it('carries the "must change password" mark only when set (pwc claim)', async () => {
    const tokens = createTokenService(config);
    const pending = await tokens.signAccessToken({ ...claims, mustChangePassword: true });
    const normal = await tokens.signAccessToken(claims);
    const payload = (t: string) =>
      JSON.parse(Buffer.from(t.split('.')[1] ?? '', 'base64url').toString()) as object;
    expect(payload(pending.token)).toHaveProperty('pwc', true);
    expect(payload(normal.token)).not.toHaveProperty('pwc');
    await expect(tokens.verifyAccessToken(pending.token)).resolves.toMatchObject({
      mustChangePassword: true,
    });
  });

  it('reports TOKEN_EXPIRED after the TTL', async () => {
    let clock = new Date('2026-01-01T00:00:00Z');
    const tokens = createTokenService(config, () => clock);
    const { token } = await tokens.signAccessToken(claims);
    clock = new Date('2026-01-01T00:16:00Z');
    await expect(tokens.verifyAccessToken(token)).rejects.toMatchObject({
      status: 401,
      code: 'TOKEN_EXPIRED',
    });
  });

  it('rejects a token signed with another key', async () => {
    const other = createTokenService({ ...config, JWT_ACCESS_SECRET: 'z'.repeat(40) });
    const { token } = await other.signAccessToken(claims);
    await expect(createTokenService(config).verifyAccessToken(token)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('rejects the "alg: none" trick', async () => {
    const unsigned = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(
      JSON.stringify({ sub: 'u', org: 'o', role: 'admin', sid: 's' }),
    ).toString('base64url')}.`;
    await expect(createTokenService(config).verifyAccessToken(unsigned)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('rejects a correctly signed token with an unknown role', async () => {
    const key = new TextEncoder().encode(config.JWT_ACCESS_SECRET);
    const token = await new SignJWT({ org: 'o', role: 'superuser', sid: 's' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('u')
      .setIssuer('wms-api')
      .setAudience('wms-web')
      .setExpirationTime('5m')
      .sign(key);
    await expect(createTokenService(config).verifyAccessToken(token)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });
});

describe('refresh tokens', () => {
  it('are random, URL-safe, and hashed deterministically', () => {
    const a = generateRefreshToken();
    expect(a).toMatch(/^[\w-]{43}$/);
    expect(generateRefreshToken()).not.toBe(a);
    expect(hashRefreshToken(a)).toBe(hashRefreshToken(a));
    expect(hashRefreshToken(a)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('password hashing', () => {
  it('produces salted argon2id hashes that verify', async () => {
    const h1 = await hashPassword('s3cret-passphrase');
    const h2 = await hashPassword('s3cret-passphrase');
    expect(h1).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(h1).not.toBe(h2); // different salt each time
    expect(await verifyPassword(h1, 's3cret-passphrase')).toBe(true);
    expect(await verifyPassword(h1, 'wrong')).toBe(false);
  });
});

describe('authenticate + requirePermission (no DB needed)', () => {
  const app = buildTestApp();
  const tokens = createTokenService(config);
  const tokenFor = async (role: 'viewer' | 'manager') =>
    (await tokens.signAccessToken({ userId: 'u', orgId: 'o', role, sessionId: 's' })).token;

  it('401 + WWW-Authenticate without a token', async () => {
    const res = await request(app).get('/api/v1/org/members');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
    expect(res.headers['www-authenticate']).toBe('Bearer');
  });

  it('401 TOKEN_EXPIRED for an expired token', async () => {
    const past = createTokenService(config, () => new Date(Date.now() - 3_600_000));
    const { token } = await past.signAccessToken({
      userId: 'u',
      orgId: 'o',
      role: 'viewer',
      sessionId: 's',
    });
    const res = await request(app).get('/api/v1/org/members').auth(token, { type: 'bearer' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('TOKEN_EXPIRED');
    expect(res.headers['www-authenticate']).toContain('invalid_token');
  });

  it('403 when the role lacks the permission (checked before any DB access)', async () => {
    const res = await request(app)
      .get('/api/v1/org/members')
      .auth(await tokenFor('viewer'), { type: 'bearer' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('403 PASSWORD_CHANGE_REQUIRED while a temporary password is pending', async () => {
    const { token } = await tokens.signAccessToken({
      userId: 'u',
      orgId: 'o',
      role: 'manager',
      sessionId: 's',
      mustChangePassword: true,
    });
    const res = await request(app).get('/api/v1/org/members').auth(token, { type: 'bearer' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('unknown API routes are 404, not 401', async () => {
    const res = await request(app).get('/api/v1/nope');
    expect(res.status).toBe(404);
  });
});
