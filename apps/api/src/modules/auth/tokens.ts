import { createHash, randomBytes } from 'node:crypto';
import { errors as joseErrors, jwtVerify, SignJWT } from 'jose';
import { ErrorCode, RoleSchema, type Role } from '@wms/shared';
import type { Config } from '../../config/env.js';
import { UnauthenticatedError } from '../../lib/errors.js';

/**
 * Two kinds of token (ADR-0004):
 *
 * ACCESS TOKEN — a short-lived (15 min) signed JWT sent as `Authorization: Bearer <jwt>`.
 *   The API verifies its signature with a secret key; no database lookup per request, so it
 *   scales horizontally for free. Downside: it can't be revoked before it expires, which is
 *   exactly why it is short-lived. Kept in browser MEMORY only (not localStorage, where any
 *   XSS script could steal it).
 *
 * REFRESH TOKEN — a long-lived (7 days) random string in an httpOnly cookie (JavaScript can't
 *   read it). Used only to get a new access token. Stored hashed in the DB, so it CAN be
 *   revoked (logout, reuse detection, user deactivated).
 */

export const JWT_ISSUER = 'wms-api';
export const JWT_AUDIENCE = 'wms-web';

/** What the API knows about the caller after verifying the access token. */
export interface AccessClaims {
  userId: string;
  orgId: string;
  role: Role;
  /** Session id = refresh-token family id. Lets logs tie requests to one login session. */
  sessionId: string;
  /**
   * The user still has a generated temporary password (`pwc` claim, ADR-0032). `authenticate`
   * then refuses every route except the few that let them set their own password. Carried in
   * the token so this check costs no database query. Absent means false (seed scripts and
   * tests build contexts without it); verifyAccessToken always sets it.
   */
  mustChangePassword?: boolean;
}

export interface TokenService {
  signAccessToken(claims: AccessClaims): Promise<{ token: string; expiresIn: number }>;
  verifyAccessToken(token: string): Promise<AccessClaims>;
}

export function createTokenService(
  config: Pick<Config, 'JWT_ACCESS_SECRET' | 'ACCESS_TOKEN_TTL'>,
  now: () => Date = () => new Date(),
): TokenService {
  const key = new TextEncoder().encode(config.JWT_ACCESS_SECRET);

  return {
    async signAccessToken({ userId, orgId, role, sessionId, mustChangePassword }) {
      const iat = Math.floor(now().getTime() / 1000);
      // `pwc` is only present when true, so ordinary tokens stay exactly as they were.
      const claims = mustChangePassword
        ? { org: orgId, role, sid: sessionId, pwc: true }
        : { org: orgId, role, sid: sessionId };
      const token = await new SignJWT(claims)
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject(userId)
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE)
        .setIssuedAt(iat)
        .setExpirationTime(iat + config.ACCESS_TOKEN_TTL)
        .sign(key);
      return { token, expiresIn: config.ACCESS_TOKEN_TTL };
    },

    async verifyAccessToken(token) {
      try {
        const { payload } = await jwtVerify(token, key, {
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
          algorithms: ['HS256'], // pin the algorithm: never accept "none" or a swapped alg
          currentDate: now(),
        });
        const role = RoleSchema.safeParse(payload.role);
        if (
          typeof payload.sub !== 'string' ||
          typeof payload.org !== 'string' ||
          typeof payload.sid !== 'string' ||
          !role.success
        ) {
          throw new UnauthenticatedError(ErrorCode.UNAUTHENTICATED, {
            detail: 'Malformed access token.',
          });
        }
        return {
          userId: payload.sub,
          orgId: payload.org,
          role: role.data,
          sessionId: payload.sid,
          mustChangePassword: payload.pwc === true,
        };
      } catch (err) {
        if (err instanceof UnauthenticatedError) throw err;
        if (err instanceof joseErrors.JWTExpired) {
          throw new UnauthenticatedError(ErrorCode.TOKEN_EXPIRED, {
            detail: 'Access token expired. Refresh it and retry.',
            headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' },
          });
        }
        // Bad signature, wrong issuer/audience, garbage input: same answer, no hints.
        throw new UnauthenticatedError(ErrorCode.UNAUTHENTICATED, {
          detail: 'Invalid access token.',
          headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' },
          cause: err,
        });
      }
    },
  };
}

/** 256 random bits, URL-safe. Unguessable, so it needs no slow hash. */
export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Refresh tokens are stored as SHA-256 hashes. A fast hash is fine here (unlike passwords)
 * because the input is 256 random bits: there is nothing to brute-force. And being
 * deterministic, the hash can be looked up by a unique index.
 */
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
