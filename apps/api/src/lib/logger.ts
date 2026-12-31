import { pino, type Logger, type LoggerOptions } from 'pino';
import type { Config } from '../config/env.js';

export type { Logger };

/**
 * Paths whose values are replaced with "[Redacted]" before a log line is written.
 * Secrets and personal data must never reach log storage (logs are copied to many
 * places and kept for a long time). Add to this list whenever a new sensitive field appears.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.newPassword',
  '*.currentPassword',
  '*.temporaryPassword',
  '*.passwordHash',
  'temporaryPassword',
  'passwordHash',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secret',
  'password',
  'token',
];

/** Error properties that may hold user data: bound SQL values ("$1" = an email, a token hash…). */
const UNSAFE_ERROR_KEYS = new Set(['params', 'parameters']);

/**
 * Error serializer (Phase 10 security review, L5). Drizzle wraps a failed query in an error that
 * carries the SQL text AND its bound parameters. The SQL is useful when debugging; the
 * parameters can be personal data or secrets, and redact paths can't reach every depth of a
 * cause chain. So: pino's standard serializer, then drop unsafe keys at any depth.
 */
export function serializeError(err: unknown): unknown {
  const scrub = (value: unknown, depth: number): unknown => {
    if (depth > 8 || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = UNSAFE_ERROR_KEYS.has(key) ? '[Redacted]' : scrub(v, depth + 1);
    }
    return out;
  };
  const base = err instanceof Error ? pino.stdSerializers.err(err) : err;
  return scrub(base, 0);
}

/**
 * Create the root logger. One JSON object per line on stdout:
 *   {"level":30,"time":"…","service":"wms-api","env":"production","requestId":"…","msg":"…"}
 * The platform (Render, Docker) collects stdout; we never write log files ourselves.
 * In development the output is piped through pino-pretty for human-readable colours.
 */
export function createLogger(
  config: Pick<Config, 'LOG_LEVEL' | 'NODE_ENV' | 'APP_VERSION'>,
): Logger {
  const options: LoggerOptions = {
    level: config.LOG_LEVEL,
    base: { service: 'wms-api', env: config.NODE_ENV, version: config.APP_VERSION },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
    serializers: { err: serializeError },
    formatters: {
      // "level":"info" instead of "level":30 — easier to filter in any log tool.
      level: (label) => ({ level: label }),
    },
  };

  if (config.NODE_ENV === 'development') {
    return pino({
      ...options,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:HH:MM:ss.l',
          ignore: 'pid,hostname,service,env,version',
        },
      },
    });
  }
  return pino(options);
}
