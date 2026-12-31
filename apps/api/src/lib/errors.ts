import { ErrorCode, type FieldError } from '@wms/shared';

/**
 * Typed error hierarchy. Services throw these; the central error handler turns them into
 * RFC 9457 problem+json responses (middleware/error-handler.ts). Never throw plain `Error`
 * for an expected condition, and never write `res.status(4xx)` by hand in a controller.
 *
 *   AppError
 *   ├─ ValidationError      400  input failed validation (with per-field errors)
 *   ├─ UnauthenticatedError 401  not logged in / token invalid
 *   ├─ ForbiddenError       403  logged in but lacks the permission
 *   ├─ NotFoundError        404  resource doesn't exist (in this tenant)
 *   ├─ ConflictError        409  state conflict, uniqueness, concurrency
 *   ├─ BusinessRuleError    422  valid input but a business rule forbids it
 *   └─ ServiceUnavailableError 503 a dependency (DB) is down
 */
export interface AppErrorOptions {
  detail?: string;
  /** Extra structured context for logs only. Never sent to the client. */
  context?: Record<string, unknown>;
  cause?: unknown;
  /** Extra response headers, e.g. WWW-Authenticate on 401. */
  headers?: Record<string, string>;
  /**
   * Per-field problems sent to the client in `errors` (any status, not only 400): e.g. a 409
   * DUPLICATE_CODE points at `body.code` so the form can highlight the right input.
   */
  errors?: FieldError[];
}

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail: string | undefined;
  readonly context: Record<string, unknown> | undefined;
  readonly headers: Record<string, string> | undefined;
  readonly errors: FieldError[] | undefined;
  /** Expected errors (4xx) are logged at "warn"; unexpected ones at "error". */
  readonly expose: boolean;

  constructor(status: number, code: string, title: string, options: AppErrorOptions = {}) {
    super(
      options.detail ?? title,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = new.target.name;
    this.status = status;
    this.code = code;
    this.title = title;
    this.detail = options.detail;
    this.context = options.context;
    this.headers = options.headers;
    this.errors = options.errors;
    this.expose = status < 500;
  }
}

export class ValidationError extends AppError {
  declare readonly errors: FieldError[];
  constructor(errors: FieldError[], options: AppErrorOptions = {}) {
    super(400, ErrorCode.VALIDATION_FAILED, 'Validation failed', {
      ...options,
      errors,
      detail: options.detail ?? 'One or more fields are invalid.',
    });
  }
}

/**
 * 401. The default code is UNAUTHENTICATED; auth uses more specific codes (TOKEN_EXPIRED,
 * INVALID_CREDENTIALS, SESSION_EXPIRED) so the web app can react correctly.
 * Always sends `WWW-Authenticate: Bearer` as HTTP requires for 401.
 */
export class UnauthenticatedError extends AppError {
  constructor(code: string = ErrorCode.UNAUTHENTICATED, options: AppErrorOptions = {}) {
    super(401, code, 'Authentication required', {
      ...options,
      headers: { 'WWW-Authenticate': 'Bearer', ...options.headers },
    });
  }
}

/** 403. The default code is FORBIDDEN; a few cases use a more specific one the web app acts on. */
export class ForbiddenError extends AppError {
  constructor({
    code = ErrorCode.FORBIDDEN,
    ...options
  }: AppErrorOptions & { code?: string } = {}) {
    super(403, code, 'Forbidden', options);
  }
}

export class NotFoundError extends AppError {
  constructor(code: string = ErrorCode.NOT_FOUND, options: AppErrorOptions = {}) {
    super(404, code, 'Resource not found', options);
  }
}

export class ConflictError extends AppError {
  constructor(code: string = ErrorCode.CONFLICT, options: AppErrorOptions = {}) {
    super(409, code, 'Conflict', options);
  }
}

export class BusinessRuleError extends AppError {
  constructor(code: string = ErrorCode.BUSINESS_RULE_VIOLATION, options: AppErrorOptions = {}) {
    super(422, code, 'Business rule violated', options);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(503, ErrorCode.SERVICE_UNAVAILABLE, 'Service unavailable', options);
  }
}
