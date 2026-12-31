import { z } from 'zod';

/**
 * Stable, machine-readable error codes. They are part of the API contract:
 * clients (web app, Postman tests, integrations) switch on `code`, never on English text.
 * Adding a code is safe; renaming or removing one is a breaking change. See ADR-0009.
 */
export const ErrorCode = {
  // Generic HTTP-level
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  ROUTE_NOT_FOUND: 'ROUTE_NOT_FOUND',
  CONFLICT: 'CONFLICT',
  BUSINESS_RULE_VIOLATION: 'BUSINESS_RULE_VIOLATION',
  RATE_LIMITED: 'RATE_LIMITED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  MALFORMED_JSON: 'MALFORMED_JSON',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  // Transient (Phase 10): safe to retry after Retry-After seconds. Nothing was saved.
  /** 503: a query ran longer than the statement timeout and was cancelled. */
  DATABASE_TIMEOUT: 'DATABASE_TIMEOUT',
  /** 503: two requests collided in the database (deadlock / serialization); retry. */
  TRANSIENT_CONFLICT: 'TRANSIENT_CONFLICT',
  // Authentication (401) — distinct codes so the web app knows what to do next:
  //   TOKEN_EXPIRED → silently refresh and retry; anything else → go to the login page.
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  // Login needs an organization choice (user belongs to several) — 422
  ORGANIZATION_REQUIRED: 'ORGANIZATION_REQUIRED',
  // Users and passwords (ADR-0032)
  /** 403: the user still has a temporary password; only change-password, me and logout work. */
  PASSWORD_CHANGE_REQUIRED: 'PASSWORD_CHANGE_REQUIRED',
  /** 400: the new password breaks the password policy; `errors` points at the field. */
  WEAK_PASSWORD: 'WEAK_PASSWORD',
  /** 400: the "current password" given to change-password is wrong. */
  WRONG_PASSWORD: 'WRONG_PASSWORD',
  /** 409: an account with this email already exists (emails are unique across the system). */
  EMAIL_TAKEN: 'EMAIL_TAKEN',
  /** 422: the change would leave the organization without an active admin. */
  LAST_ADMIN: 'LAST_ADMIN',
  /** 422: admins can't deactivate themselves or change their own role here. */
  CANNOT_CHANGE_SELF: 'CANNOT_CHANGE_SELF',
  /** 422: the user also belongs to another organization, so only they can change their password. */
  SHARED_ACCOUNT: 'SHARED_ACCOUNT',
  // Master data (Phase 3)
  /** 409: the record changed since the client read it (optimistic concurrency, ADR-0013). */
  STALE_VERSION: 'STALE_VERSION',
  /** 409: a record with this code already exists in the organization. */
  DUPLICATE_CODE: 'DUPLICATE_CODE',
  /** 422: a referenced record (warehouse, parent location, home bin…) doesn't exist here. */
  REFERENCE_NOT_FOUND: 'REFERENCE_NOT_FOUND',
  /** 422: a location can't be placed under this parent (e.g. a zone inside a bin). */
  INVALID_HIERARCHY: 'INVALID_HIERARCHY',
  /** 422: deactivation blocked because active records still depend on this one. */
  IN_USE: 'IN_USE',
  /** 415: the request body has the wrong Content-Type (e.g. a CSV import sent as JSON). */
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  /** 422: a CSV import had row errors, so nothing was saved; `errors` lists them. */
  IMPORT_REJECTED: 'IMPORT_REJECTED',
  // Inventory (Phase 4)
  /** 422: the movement would take on hand below zero, or below what is already allocated. */
  INSUFFICIENT_STOCK: 'INSUFFICIENT_STOCK',
  /** 400: a stock-changing POST arrived without an `Idempotency-Key` header. */
  IDEMPOTENCY_KEY_REQUIRED: 'IDEMPOTENCY_KEY_REQUIRED',
  /** 422: the key was already used for a DIFFERENT request (client bug: keys are per action). */
  IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED',
  /** 409: the first request with this key is still running; retry in a moment. */
  IDEMPOTENCY_IN_PROGRESS: 'IDEMPOTENCY_IN_PROGRESS',
  // Inbound and tasks (Phase 5)
  /** 422: the ASN's status doesn't allow this action (e.g. receiving on a CLOSED ASN). */
  ASN_INVALID_STATE: 'ASN_INVALID_STATE',
  /** 422: the item being received isn't one of the ASN's lines. */
  ITEM_NOT_ON_ASN: 'ITEM_NOT_ON_ASN',
  /** 422: the task's status doesn't allow this action (e.g. completing a DONE task). */
  TASK_INVALID_STATE: 'TASK_INVALID_STATE',
  /** 409: the task is assigned to someone else. */
  TASK_NOT_ASSIGNED: 'TASK_NOT_ASSIGNED',
  /** 400: the bin differs from the suggested one, so a reason is needed. */
  OVERRIDE_REASON_REQUIRED: 'OVERRIDE_REASON_REQUIRED',
  /** 422: the location exists but has the wrong type for this step (e.g. putaway to the dock). */
  INVALID_LOCATION_TYPE: 'INVALID_LOCATION_TYPE',
  // Outbound (Phase 6)
  /** 422: the order's status doesn't allow this action (e.g. shipping an order still being picked). */
  ORDER_INVALID_STATE: 'ORDER_INVALID_STATE',
  /** 422: allocation found no available stock for any open line; nothing was reserved. */
  NOTHING_TO_ALLOCATE: 'NOTHING_TO_ALLOCATE',
  /** 422: the scanned bin is not the bin the task says to pick from. */
  WRONG_LOCATION: 'WRONG_LOCATION',
  /** 422: the scanned item is not the item the task says to pick. */
  WRONG_ITEM: 'WRONG_ITEM',
  // Cycle counts (Phase 7)
  /** 422: the count's status doesn't allow this action (e.g. approving while bins are still being counted). */
  COUNT_INVALID_STATE: 'COUNT_INVALID_STATE',
  /** 422: the bin's stock changed after it was counted, so the count can't be approved: recount it. */
  COUNT_STALE: 'COUNT_STALE',
  /** 422: the bin is already part of another open count. */
  BIN_ALREADY_IN_COUNT: 'BIN_ALREADY_IN_COUNT',
  /** 403: the person who counted a bin can't approve its correction (separation of duties). */
  SELF_APPROVAL: 'SELF_APPROVAL',
  // Database-derived (translated from Postgres error codes)
  UNIQUE_VIOLATION: 'UNIQUE_VIOLATION',
  FOREIGN_KEY_VIOLATION: 'FOREIGN_KEY_VIOLATION',
  CHECK_VIOLATION: 'CHECK_VIOLATION',
  /** 422: a quantity or total would exceed what the database column can hold (Phase 10). */
  NUMBER_OUT_OF_RANGE: 'NUMBER_OUT_OF_RANGE',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** One field-level validation problem, e.g. { path: "lines.0.qty", message: "Must be > 0" }. */
export const FieldErrorSchema = z.object({
  path: z.string(),
  message: z.string(),
});
export type FieldError = z.infer<typeof FieldErrorSchema>;

/**
 * RFC 9457 "Problem Details for HTTP APIs" body, plus our extensions
 * (`code`, `requestId`, `errors`). Every non-2xx API response has this shape,
 * with Content-Type: application/problem+json.
 */
export const ProblemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  instance: z.string().optional(),
  code: z.string(),
  requestId: z.string().optional(),
  errors: z.array(FieldErrorSchema).optional(),
});
export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';
