import type { DependencyCheck, HealthResponse } from '@wms/shared';
import type { Config } from '../../config/env.js';
import type { Logger } from '../../lib/logger.js';

export interface HealthDeps {
  /** Resolves if the database answers, rejects otherwise. Injected so tests can fake it. */
  pingDatabase: () => Promise<void>;
  config: Pick<Config, 'NODE_ENV' | 'APP_VERSION' | 'HEALTH_CHECK_TIMEOUT_MS'>;
  /** Failure details are logged here (server side), not returned to callers in production. */
  logger: Logger;
  /** Clock, injectable for deterministic tests. */
  now?: () => Date;
}

export interface HealthService {
  readiness(): Promise<HealthResponse>;
}

/** Reject if `promise` takes longer than `ms`: a hung DB must not hang the health check. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Service layer: the "business logic" of health — which dependencies to check and how to
 * summarise them. It knows nothing about HTTP (no req/res), so it is reusable and easy to test.
 */
export function createHealthService({
  pingDatabase,
  config,
  logger,
  now = () => new Date(),
}: HealthDeps): HealthService {
  async function checkDatabase(): Promise<DependencyCheck> {
    const started = performance.now();
    try {
      await withTimeout(pingDatabase(), config.HEALTH_CHECK_TIMEOUT_MS);
      return { status: 'up', latencyMs: Math.round(performance.now() - started) };
    } catch (err) {
      const latencyMs = Math.round(performance.now() - started);
      // Full detail goes to the server log only. The health endpoints are public, and raw
      // driver messages can reveal internals (DB user names, hosts). In production callers
      // get a generic reason; in development the first line helps you debug quickly.
      logger.warn({ err, latencyMs }, 'database health check failed');
      const reason =
        config.NODE_ENV === 'production'
          ? 'unavailable'
          : err instanceof Error
            ? (err.message.split('\n')[0] ?? 'error')
            : 'error';
      return { status: 'down', latencyMs, error: reason };
    }
  }

  return {
    async readiness() {
      const database = await checkDatabase();
      return {
        status: database.status === 'up' ? 'ok' : 'degraded',
        service: 'wms-api',
        version: config.APP_VERSION,
        environment: config.NODE_ENV,
        uptimeSeconds: Math.round(process.uptime()),
        timestamp: now().toISOString(),
        checks: { database },
      };
    },
  };
}
