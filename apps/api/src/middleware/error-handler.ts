import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { ErrorCode, PROBLEM_CONTENT_TYPE, type ProblemDetails } from '@wms/shared';
import { AppError, ValidationError } from '../lib/errors.js';
import { translatePgError, translateTransientError } from '../lib/pg-errors.js';
import { zodIssuesToFieldErrors } from './validate.js';

const PROBLEM_TYPE_BASE = 'https://wms.local/problems/';

/** Body-parser (express.json) errors carry a `type` string we can recognise. */
function fromBodyParser(err: unknown): AppError | undefined {
  if (typeof err !== 'object' || err === null || !('type' in err)) return undefined;
  switch ((err as { type: unknown }).type) {
    case 'entity.parse.failed':
      return new AppError(400, ErrorCode.MALFORMED_JSON, 'Malformed JSON', {
        detail: 'The request body is not valid JSON.',
      });
    case 'entity.too.large':
      return new AppError(413, ErrorCode.PAYLOAD_TOO_LARGE, 'Payload too large');
    default:
      return undefined;
  }
}

/** Turn anything that was thrown into an AppError. Unknown errors become a generic 500. */
export function normalizeError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof ZodError) return new ValidationError(zodIssuesToFieldErrors(err.issues));
  return (
    fromBodyParser(err) ??
    translatePgError(err) ??
    translateTransientError(err) ??
    new AppError(500, ErrorCode.INTERNAL_ERROR, 'Internal server error', {
      detail: 'An unexpected error occurred. Quote the requestId when reporting it.',
      cause: err,
    })
  );
}

function toProblem(
  error: AppError,
  instance: string,
  requestId: string | undefined,
): ProblemDetails {
  const problem: ProblemDetails = {
    type: PROBLEM_TYPE_BASE + error.code.toLowerCase().replaceAll('_', '-'),
    title: error.title,
    status: error.status,
    code: error.code,
    instance,
  };
  if (error.detail !== undefined) problem.detail = error.detail;
  if (requestId !== undefined) problem.requestId = requestId;
  if (error.errors !== undefined) problem.errors = error.errors;
  return problem;
}

/**
 * The one place errors become HTTP responses (RFC 9457 problem+json, ADR-0009).
 * - Expected errors (4xx): logged at warn with their code.
 * - Unexpected errors (5xx): logged at error WITH the stack and original cause; the client
 *   gets only a generic message and the requestId. Stack traces never leave the server.
 * Express 5 forwards rejected promises from async handlers here automatically.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    // Response already streaming: let Express close the connection.
    next(err);
    return;
  }

  const error = normalizeError(err);
  const requestId = typeof req.id === 'string' ? req.id : undefined;
  const logContext = { code: error.code, status: error.status, ...error.context };

  if (error.status === 503) {
    // Transient (database busy / down): an operations signal, not a code bug.
    req.log.warn({ ...logContext, err: error.cause ?? err }, `request failed: ${error.code}`);
  } else if (error.status >= 500) {
    // Log the original thrown value (with its stack), not just our wrapper.
    req.log.error({ ...logContext, err: error.cause ?? err }, `request failed: ${error.code}`);
  } else {
    req.log.warn(logContext, error.detail ?? error.title);
  }

  if (error.status === 429) res.setHeader('Retry-After', '60');
  for (const [name, value] of Object.entries(error.headers ?? {})) res.setHeader(name, value);
  res
    .status(error.status)
    .type(PROBLEM_CONTENT_TYPE)
    .json(toProblem(error, req.originalUrl, requestId));
};
