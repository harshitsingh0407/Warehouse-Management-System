import express, { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { Permission } from '@wms/shared';
import { buildTestApp } from '../test/helpers.js';
import { guardKind, markGuard, requirePermission, type GuardKind } from './require-permission.js';

/**
 * Route-guard inventory (Phase 10). Walks the REAL Express app and lists every endpoint with
 * the guards in front of it. A new route without `authenticate` + a permission guard fails
 * this test, so "forgot to protect the endpoint" can't reach production.
 *
 * Guards are recognised by a marker (`markGuard`), not by function names.
 */

interface Endpoint {
  method: string;
  path: string;
  guards: GuardKind[];
}

/** The subset of Express 5 / router 2 internals this test reads. */
interface Layer {
  handle: unknown;
  rawPath?: unknown;
  route?: { path: string; methods: Record<string, boolean>; stack: Layer[] };
}

interface ScopedGuard {
  path: string;
  kind: GuardKind;
}

const join = (a: string, b: string) => `${a}/${b}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');

/** A guard mounted with `use(path, guard)` applies to everything under that path. */
const appliesTo = (guard: ScopedGuard, path: string) =>
  guard.path === '/' || path === guard.path || path.startsWith(`${guard.path}/`);

function walk(stack: Layer[], prefix: string, inherited: GuardKind[], out: Endpoint[]): void {
  const levelGuards: ScopedGuard[] = [];
  for (const layer of stack) {
    const raw = typeof layer.rawPath === 'string' ? layer.rawPath : '/';
    if (layer.route) {
      const route = layer.route;
      const routeGuards = route.stack
        .map((l) => guardKind(l.handle))
        .filter((g): g is GuardKind => g !== undefined);
      const fromLevel = levelGuards.filter((g) => appliesTo(g, route.path)).map((g) => g.kind);
      for (const method of Object.keys(route.methods)) {
        out.push({
          method: method.toUpperCase(),
          path: join(prefix, route.path),
          guards: [...inherited, ...fromLevel, ...routeGuards],
        });
      }
      continue;
    }
    const handle = layer.handle as { stack?: unknown };
    if (Array.isArray(handle.stack)) {
      const fromLevel = levelGuards.filter((g) => appliesTo(g, raw)).map((g) => g.kind);
      walk(handle.stack as Layer[], join(prefix, raw), [...inherited, ...fromLevel], out);
      continue;
    }
    const kind = guardKind(layer.handle);
    if (kind) levelGuards.push({ path: raw, kind });
  }
}

function inventory(): Endpoint[] {
  const app = buildTestApp() as unknown as { router: { stack: Layer[] } };
  const out: Endpoint[] = [];
  walk(app.router.stack, '/', [], out);
  return out;
}

/** Reachable without signing in, on purpose. Anything else under /api/v1 must be guarded. */
const PUBLIC = new Set([
  'GET /api/v1/health',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/refresh', // the httpOnly refresh cookie is the credential
  'POST /api/v1/auth/logout', // idempotent; only clears the caller's own cookie
  'POST /api/v1/client-errors', // browser error reports; size-capped and rate limited
]);

/** Signed in, but no specific permission needed: about the caller themself. */
const SIGNED_IN_ONLY = new Set(['GET /api/v1/auth/me', 'POST /api/v1/auth/change-password']);

describe('route guards', () => {
  const endpoints = inventory();
  const api = endpoints.filter((e) => e.path.startsWith('/api/v1'));
  const key = (e: Endpoint) => `${e.method} ${e.path}`;

  it('finds the whole API (sanity check of the walker)', () => {
    expect(api.length).toBeGreaterThan(60);
    expect(api.map(key)).toEqual(
      expect.arrayContaining([
        'GET /api/v1/items/:id',
        'POST /api/v1/asns/:id/receipts',
        'POST /api/v1/counts/:id/approve',
        'GET /api/v1/dashboard',
      ]),
    );
  });

  it('every protected endpoint has authenticate, then a permission guard', () => {
    const offenders = api
      .filter((e) => !PUBLIC.has(key(e)))
      .filter((e) => {
        const auth = e.guards.indexOf('authenticate');
        const permission = e.guards.indexOf('permission');
        if (auth === -1) return true;
        if (SIGNED_IN_ONLY.has(key(e))) return false;
        return permission === -1 || permission < auth;
      })
      .map(key);
    expect(offenders).toEqual([]);
  });

  it('public endpoints are exactly the allow-list (no accidental new ones)', () => {
    const unguarded = api.filter((e) => !e.guards.includes('authenticate')).map(key);
    expect(unguarded.sort()).toEqual([...PUBLIC].sort());
  });

  it('the walker really catches a forgotten guard (test of the test)', () => {
    const router = Router();
    router.get('/open', (_req, res) => res.end());
    router.get('/closed', requirePermission(Permission.USERS_READ), (_req, res) => res.end());
    const app = express();
    const requireAuth = markGuard((_req, _res, next) => next(), 'authenticate');
    app.use('/api/v1/demo', requireAuth, router);
    app.use('/api/v1/naked', router);
    const out: Endpoint[] = [];
    walk((app as unknown as { router: { stack: Layer[] } }).router.stack, '/', [], out);
    const byKey = new Map(out.map((e) => [key(e), e.guards]));
    expect(byKey.get('GET /api/v1/demo/closed')).toEqual(['authenticate', 'permission']);
    expect(byKey.get('GET /api/v1/demo/open')).toEqual(['authenticate']);
    expect(byKey.get('GET /api/v1/naked/closed')).toEqual(['permission']);
  });
});
