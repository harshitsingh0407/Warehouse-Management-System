import cors from 'cors';
import type { RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { ErrorCode } from '@wms/shared';
import type { Config } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { markGuard } from './require-permission.js';

/**
 * helmet: sets defensive HTTP headers (no MIME sniffing, no framing, HSTS, a strict
 * Content-Security-Policy, hides "X-Powered-By: Express").
 */
export function securityHeaders(): RequestHandler {
  return helmet();
}

/**
 * CORS: which *other* browser origins may call the API. In production the browser talks to
 * the API through the same-origin Netlify proxy, so CORS is rarely exercised; locally the Vite
 * proxy does the same. The allow-list still protects direct calls. `credentials: true` lets the
 * refresh-token cookie (Phase 2) be sent from allowed origins only.
 */
export function corsPolicy(config: Pick<Config, 'CORS_ORIGIN'>): RequestHandler {
  return cors({
    origin: config.CORS_ORIGIN,
    credentials: true,
    exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy', 'Retry-After'],
    maxAge: 600,
  });
}

/**
 * Rate limit per client IP (in-memory store: per instance). Excess requests get a 429
 * problem+json via the normal error handler. At scale this moves to a shared Redis store
 * and per-tenant limits (handbook 11, step 4). Login has its own stricter limiter below.
 */
export function apiRateLimit(config: Pick<Config, 'RATE_LIMIT_PER_MINUTE'>): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: config.RATE_LIMIT_PER_MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(
        new AppError(429, ErrorCode.RATE_LIMITED, 'Too many requests', {
          detail: 'Request limit exceeded. Please retry later.',
        }),
      );
    },
  });
}

/**
 * Rate limit per signed-in user (Phase 10, ADR-0028). Runs right after authenticate, so the key
 * is the user id from the verified token: one person can't flood the API by switching networks,
 * and 30 operators behind one warehouse router don't share a single budget.
 */
export function userRateLimit(config: Pick<Config, 'USER_RATE_LIMIT_PER_MINUTE'>): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: config.USER_RATE_LIMIT_PER_MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    identifier: 'per-user',
    keyGenerator: (_req, res) => `user:${res.locals.auth?.userId ?? 'anonymous'}`,
    handler: (_req, _res, next) => {
      next(
        new AppError(429, ErrorCode.RATE_LIMITED, 'Too many requests', {
          detail: 'You are sending requests too quickly. Wait a minute, then try again.',
        }),
      );
    },
  });
}

/**
 * `authenticate` followed by the per-user limit, as ONE guard (mounted everywhere requireAuth
 * is). Still marked 'authenticate' so the route-guard test recognises it.
 */
export function authenticated(
  authenticateFn: RequestHandler,
  perUser: RequestHandler,
): RequestHandler {
  return markGuard(async (req, res, next) => {
    let failed: unknown;
    let passed = false;
    await authenticateFn(req, res, (err?: unknown) => {
      if (err) failed = err;
      else passed = true;
    });
    if (failed !== undefined) return next(failed);
    if (!passed) return; // authenticate answered the request itself (it doesn't today)
    return perUser(req, res, next);
  }, 'authenticate');
}

/**
 * POST /auth/change-password checks the CURRENT password, so it is a second place to guess
 * one (someone at an unlocked computer). Like login: 10 FAILED attempts per 15 minutes, here
 * per signed-in user (it runs after authenticate). The web form checks the password rules
 * before sending, so ordinary typos in the new password rarely reach this count.
 */
export function passwordChangeRateLimit(): RequestHandler {
  return rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    identifier: 'password-change',
    keyGenerator: (_req, res) => `user:${res.locals.auth?.userId ?? 'anonymous'}`,
    handler: (_req, _res, next) => {
      next(
        new AppError(429, ErrorCode.RATE_LIMITED, 'Too many requests', {
          detail: 'Too many failed attempts to change your password. Try again in 15 minutes.',
        }),
      );
    },
  });
}

/**
 * Browser error reports (POST /client-errors) per IP: enough for a real burst, too little to be
 * a cheap way of filling the logs.
 */
export function clientErrorRateLimit(
  config: Pick<Config, 'CLIENT_ERROR_LIMIT_PER_MINUTE'>,
): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: config.CLIENT_ERROR_LIMIT_PER_MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    identifier: 'client-errors',
    handler: (_req, res) => {
      res.status(204).end(); // drop silently: the browser must never retry or show an error
    },
  });
}

/**
 * Brute-force protection for POST /auth/login. Two limits, both counting FAILED attempts only
 * (successful logins don't count), both per 15 minutes:
 *
 *   1. per IP + email (LOGIN_RATE_LIMIT_PER_15_MIN, default 10): guessing ONE account's
 *      password. Keying on IP + email means one attacker can't lock a victim out from
 *      elsewhere, and one shared office IP doesn't block all its users.
 *   2. per IP, any email (LOGIN_IP_RATE_LIMIT_PER_15_MIN, default 30; Phase 10): "password
 *      spraying" — trying a few common passwords against MANY accounts, which limit 1 alone
 *      would allow (10 tries × every email).
 *
 * There is deliberately no per-account limit across ALL IPs: anyone could then lock a real
 * user out by failing on purpose. At scale that gap is closed with step-up checks (CAPTCHA,
 * MFA) rather than lockouts (handbook 05).
 *
 * ipKeyGenerator groups IPv6 addresses by /56 network, so rotating through the billions of
 * addresses in one IPv6 allocation doesn't bypass the limit.
 */
export function loginRateLimit(
  config: Pick<Config, 'LOGIN_RATE_LIMIT_PER_15_MIN' | 'LOGIN_IP_RATE_LIMIT_PER_15_MIN'>,
): RequestHandler {
  const tooMany = (detail: string): RequestHandler => {
    return (_req, _res, next) => {
      next(new AppError(429, ErrorCode.RATE_LIMITED, 'Too many requests', { detail }));
    };
  };
  const perIp = rateLimit({
    windowMs: 15 * 60_000,
    limit: config.LOGIN_IP_RATE_LIMIT_PER_15_MIN,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    identifier: 'login-per-ip',
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),
    handler: tooMany(
      'Too many failed sign-in attempts from this network. Try again in 15 minutes.',
    ),
  });
  const perAccount = rateLimit({
    windowMs: 15 * 60_000,
    limit: config.LOGIN_RATE_LIMIT_PER_15_MIN,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    identifier: 'login-per-account',
    keyGenerator: (req) => {
      const body: unknown = req.body;
      const email =
        typeof body === 'object' &&
        body !== null &&
        'email' in body &&
        typeof body.email === 'string'
          ? body.email.trim().toLowerCase().slice(0, 254)
          : '';
      return `${ipKeyGenerator(req.ip ?? '')}|${email}`;
    },
    handler: tooMany('Too many failed sign-in attempts. Try again in 15 minutes.'),
  });
  return (req, res, next) => {
    void perIp(req, res, (err?: unknown) => {
      if (err) return next(err);
      void perAccount(req, res, next);
    });
  };
}
