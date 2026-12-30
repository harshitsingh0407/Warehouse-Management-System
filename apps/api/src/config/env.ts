import { existsSync } from 'node:fs';
import { z } from 'zod';

/**
 * The single source of truth for configuration. Every environment variable the API reads
 * is declared, typed, defaulted and validated here. Nothing else in the codebase reads
 * `process.env` directly: it receives the typed `Config` object instead.
 *
 * Fail fast: if anything is missing or malformed, the process exits at startup with a clear
 * list of problems, instead of failing on the first request hours later.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),

  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// connection string'),
  DATABASE_URL_TEST: z
    .string()
    .regex(/^postgres(ql)?:\/\//, 'must be a postgres:// connection string')
    .optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(15_000),

  /** Comma-separated list of browser origins allowed by CORS. */
  CORS_ORIGIN: z
    .string()
    .default('http://localhost:5173')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  /** Number of reverse proxies in front of the API (Netlify + Render = 2). 0 = none. */
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  /**
   * Requests per minute per client IP: a coarse abuse cap. A whole warehouse often shares one
   * public IP, so this is set well above one person's needs (Phase 10, ADR-0028).
   */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(1200),
  /** Requests per minute per signed-in user, wherever they come from (Phase 10, ADR-0028). */
  USER_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(300),
  /** Browser error reports accepted per IP per minute (POST /client-errors). */
  CLIENT_ERROR_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(20),

  // --- Auth (Phase 2, ADR-0004) ---
  /** HMAC key that signs access tokens. Anyone holding it can mint tokens: treat as a secret. */
  JWT_ACCESS_SECRET: z
    .string({ error: 'is required (generate one: see apps/api/.env.example)' })
    .min(32, 'must be at least 32 characters (generate one: see apps/api/.env.example)')
    .refine(
      (v) => !v.startsWith('CHANGE_ME'),
      'still has the placeholder value; generate a real secret',
    ),
  /** Access token lifetime, e.g. "15m", "900s", "1h". Converted to seconds. */
  ACCESS_TOKEN_TTL: z
    .string()
    .default('15m')
    .transform((v, ctx) => {
      const m = /^(\d+)([smh])$/.exec(v.trim());
      if (!m) {
        ctx.addIssue({ code: 'custom', message: 'use a number + s|m|h, e.g. "15m"' });
        return z.NEVER;
      }
      return Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2] as 's' | 'm' | 'h'];
    })
    .pipe(z.number().int().min(60).max(3600)),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  /** Failed login attempts allowed per IP + email per 15 minutes. */
  LOGIN_RATE_LIMIT_PER_15_MIN: z.coerce.number().int().min(1).default(10),
  /** Failed login attempts allowed per IP, whatever the email, per 15 minutes (Phase 10). */
  LOGIN_IP_RATE_LIMIT_PER_15_MIN: z.coerce.number().int().min(1).default(30),
  /**
   * Password checks (argon2id, ~19 MiB and ~30 ms each) allowed to run at once, and how many may
   * wait. Beyond that, login answers 503 + Retry-After instead of queueing without limit and
   * starving the server (Phase 10).
   */
  PASSWORD_CHECK_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
  PASSWORD_CHECK_QUEUE: z.coerce.number().int().min(0).max(10_000).default(50),
  /**
   * Send the refresh cookie only over HTTPS. Defaults to true in production. Browsers treat
   * http://localhost as secure, so local container runs still work.
   */
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),

  HEALTH_CHECK_TIMEOUT_MS: z.coerce.number().int().min(100).default(2_000),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1_000).default(10_000),

  APP_VERSION: z.string().default('0.1.0-dev'),
});

/** COOKIE_SECURE is resolved (no longer optional) after parsing: see parseEnv. */
export type Config = Omit<z.infer<typeof EnvSchema>, 'COOKIE_SECURE'> & { COOKIE_SECURE: boolean };

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

function toProblems(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
}

/** Validate a plain object of env vars. Pure function: used directly by tests. */
export function parseEnv(source: Record<string, string | undefined>): Config {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    throw new ConfigError(toProblems(result.error));
  }
  const { COOKIE_SECURE, ...rest } = result.data;
  return { ...rest, COOKIE_SECURE: COOKIE_SECURE ?? rest.NODE_ENV === 'production' };
}

/**
 * The subset of config the database CLI scripts need (migrate/seed/reset). A production
 * pre-deploy "migrate" step needs only DATABASE_URL, not the JWT secret.
 */
const DbEnvSchema = EnvSchema.pick({
  NODE_ENV: true,
  LOG_LEVEL: true,
  APP_VERSION: true,
  DATABASE_URL: true,
  DB_POOL_MAX: true,
  DB_STATEMENT_TIMEOUT_MS: true,
});
export type DbConfig = z.infer<typeof DbEnvSchema>;

export function loadDbConfig(envFile = '.env'): DbConfig {
  if (process.env.NODE_ENV !== 'production' && existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  const result = DbEnvSchema.safeParse(process.env);
  if (!result.success) throw new ConfigError(toProblems(result.error));
  return result.data;
}

/**
 * Load configuration for the running process.
 * Outside production, values from `apps/api/.env` (git-ignored) are loaded first; real
 * environment variables always win. In production the platform (Render) injects them.
 */
export function loadConfig(envFile = '.env'): Config {
  if (process.env.NODE_ENV !== 'production' && existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  return parseEnv(process.env);
}
