import { ErrorCode } from '@wms/shared';
import { AppError, BusinessRuleError, ConflictError, ServiceUnavailableError } from './errors.js';

/**
 * Translate PostgreSQL errors into domain errors. The database is our last line of defence
 * (UNIQUE, FOREIGN KEY, CHECK constraints): when it rejects a write, the client should get a
 * meaningful 409, not a 500. Codes: https://www.postgresql.org/docs/16/errcodes-appendix.html
 *
 * Returns undefined when the error is not a recognised Postgres constraint error.
 */
interface PgErrorLike {
  code: string;
  constraint?: string;
  table?: string;
  detail?: string;
}

function isPgError(err: unknown): err is PgErrorLike {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code: unknown }).code === 'string' &&
    /^[0-9A-Z]{5}$/.test((err as { code: string }).code)
  );
}

/**
 * Drizzle wraps driver errors in a DrizzleQueryError ("Failed query: …") whose `cause` is the
 * original pg error. Walk the cause chain (bounded) to find the Postgres error.
 */
export function findPgError(err: unknown): PgErrorLike | undefined {
  return causeChain(err).find(isPgError);
}

export function translatePgError(thrown: unknown): AppError | undefined {
  const err = findPgError(thrown);
  if (!err) return undefined;
  // Constraint name goes to logs (context), not to the client (detail): it is internal.
  const context = { pgCode: err.code, constraint: err.constraint, table: err.table };

  switch (err.code) {
    case '23505':
      return new ConflictError(ErrorCode.UNIQUE_VIOLATION, {
        detail: 'A record with the same unique value already exists.',
        context,
        cause: err,
      });
    case '23503':
      return new ConflictError(ErrorCode.FOREIGN_KEY_VIOLATION, {
        detail: 'The record references, or is referenced by, another record.',
        context,
        cause: err,
      });
    case '23514':
      return new ConflictError(ErrorCode.CHECK_VIOLATION, {
        detail: 'The change would violate a data rule.',
        context,
        cause: err,
      });
    case '22003':
      // numeric_value_out_of_range: e.g. a bin's on-hand would pass 2,147,483,647 (integer).
      // A client-correctable 422, not a 500 (Phase 10 security review).
      return new BusinessRuleError(ErrorCode.NUMBER_OUT_OF_RANGE, {
        detail: 'A quantity or total is too large. Nothing was saved.',
        context,
        cause: err,
      });
    default:
      return undefined;
  }
}

/** Node socket errors that mean "the database could not be reached". */
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

/** Messages node-postgres uses for pool / connection failures (they carry no code). */
const POOL_MESSAGES = [
  'timeout exceeded when trying to connect', // pool full: no free connection in time
  'Connection terminated', // server closed the connection (restart, network)
  'Client has encountered a connection error',
];

function causeChain(err: unknown): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth++) {
    chain.push(current);
    current = typeof current === 'object' && 'cause' in current ? current.cause : undefined;
  }
  return chain;
}

/**
 * Failures that are not the client's fault and usually pass on their own (Phase 10, ADR-0029).
 * They become 503 + Retry-After instead of a vague 500, so the browser can say "try again in a
 * moment" and a retry is safe: the transaction rolled back, and the idempotency key was released.
 *
 *   57014 query_canceled (statement_timeout)        → 503 DATABASE_TIMEOUT
 *   40001 serialization_failure, 40P01 deadlock     → 503 TRANSIENT_CONFLICT (retry after 1 s)
 *   08xxx connection, 53300 too many connections,
 *   57P01/57P02/57P03 server shutting down/starting,
 *   socket errors, pool timeout                     → 503 SERVICE_UNAVAILABLE
 */
export function translateTransientError(thrown: unknown): AppError | undefined {
  const pg = findPgError(thrown);
  if (pg) {
    const context = { pgCode: pg.code };
    if (pg.code === '57014') {
      return new AppError(503, ErrorCode.DATABASE_TIMEOUT, 'Request took too long', {
        detail: 'The request took too long and was stopped. Nothing was saved. Try again.',
        headers: { 'Retry-After': '5' },
        context,
        cause: pg,
      });
    }
    if (pg.code === '40001' || pg.code === '40P01') {
      return new AppError(503, ErrorCode.TRANSIENT_CONFLICT, 'Busy, try again', {
        detail: 'Another change collided with this one. Nothing was saved. Try again.',
        headers: { 'Retry-After': '1' },
        context,
        cause: pg,
      });
    }
    if (pg.code.startsWith('08') || pg.code === '53300' || /^57P0[123]$/.test(pg.code)) {
      return databaseUnavailable(context, pg);
    }
  }
  for (const link of causeChain(thrown)) {
    if (typeof link !== 'object' || link === null) continue;
    const code = 'code' in link ? link.code : undefined;
    if (typeof code === 'string' && NETWORK_CODES.has(code)) {
      return databaseUnavailable({ errno: code }, link);
    }
    const message = 'message' in link ? link.message : undefined;
    if (typeof message === 'string' && POOL_MESSAGES.some((m) => message.includes(m))) {
      return databaseUnavailable({ reason: 'pool' }, link);
    }
  }
  return undefined;
}

function databaseUnavailable(context: Record<string, unknown>, cause: unknown): AppError {
  return new ServiceUnavailableError({
    detail: 'The database is not reachable right now. Nothing was saved. Try again shortly.',
    headers: { 'Retry-After': '10' },
    context,
    cause,
  });
}
