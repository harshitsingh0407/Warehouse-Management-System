import { pino } from 'pino';
import { createApp, type AppDeps } from '../app.js';
import { parseEnv, type Config } from '../config/env.js';
import type { Db } from '../db/client.js';
import type { Logger } from '../lib/logger.js';

/** A valid config for tests. The DB URL is never contacted by unit tests (pingDatabase is faked). */
export function testConfig(overrides: Record<string, string> = {}): Config {
  return parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://test:test@localhost:5432/unused',
    APP_VERSION: '0.1.0-test',
    JWT_ACCESS_SECRET: 'test-only-secret-that-is-at-least-32-characters-long',
    ...overrides,
  });
}

export const silentLogger: Logger = pino({ level: 'silent' });

/**
 * Stand-in for the database in unit tests: any use fails loudly, so a "unit" test can't
 * silently depend on a real DB. Integration tests (*.int.test.ts) pass a real Db instead.
 */
export const noDb = new Proxy({} as Db, {
  get(_target, prop) {
    throw new Error(`unit test touched the database (db.${String(prop)}); use an integration test`);
  },
});

/** Build the real Express app with fake dependencies. */
export function buildTestApp(deps: Partial<AppDeps> = {}) {
  return createApp({
    config: testConfig(),
    logger: silentLogger,
    db: noDb,
    pingDatabase: () => Promise.resolve(),
    ...deps,
  });
}
