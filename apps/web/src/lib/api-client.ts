import type { z } from 'zod';
import {
  AuthResponseSchema,
  ErrorCode,
  ProblemDetailsSchema,
  type AuthResponse,
  type FieldError,
  type ProblemDetails,
} from '@wms/shared';
import { getAccessToken, sessionStore } from './session-store';

/** All API calls go through the same-origin proxy (Vite locally, Netlify in production). */
export const API_BASE = '/api/v1';

/**
 * Every failed API call becomes an ApiError carrying the server's problem+json fields, so UI
 * code can branch on `code` (stable) and show `detail` / per-field `errors`.
 * Client-side failures use pseudo-codes: NETWORK_ERROR (API unreachable) and
 * INVALID_RESPONSE (server answered something that doesn't match the shared contract).
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string | undefined;
  readonly requestId: string | undefined;
  readonly fieldErrors: FieldError[];
  /** From the Retry-After header (429, 503): how long the server asks us to wait. */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    problem: Pick<ProblemDetails, 'status' | 'code' | 'title'> & Partial<ProblemDetails>,
    retryAfterSeconds?: number,
  ) {
    super(problem.detail ?? problem.title);
    this.name = 'ApiError';
    this.status = problem.status;
    this.code = problem.code;
    this.detail = problem.detail;
    this.requestId = problem.requestId;
    this.fieldErrors = problem.errors ?? [];
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Retry-After in seconds (we only send the number form); undefined when absent or odd. */
function retryAfterOf(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (raw === null || !/^\d{1,5}$/.test(raw.trim())) return undefined;
  return Number(raw.trim());
}

export interface ApiRequest<T> {
  /** Zod schema from @wms/shared: the response is validated at runtime before use. */
  schema: z.ZodType<T>;
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  /** A non-JSON body sent as-is, e.g. a CSV file: { data: text, contentType: 'text/csv' }. */
  rawBody?: { data: string; contentType: string };
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /**
   * Send the access token and transparently refresh it once if it expired (default true).
   * false for the auth endpoints themselves (login/refresh/logout).
   */
  auth?: boolean;
}

async function toApiError(res: Response): Promise<ApiError> {
  const requestId = res.headers.get('x-request-id') ?? undefined;
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    parsed = undefined;
  }
  const problem = ProblemDetailsSchema.safeParse(parsed);
  if (problem.success) return new ApiError(problem.data, retryAfterOf(res));

  // Not problem+json: typically the proxy answering because the API is down (502/504/500).
  const unreachable =
    res.status === 502 || res.status === 503 || res.status === 504 || res.status === 500;
  return new ApiError({
    status: res.status,
    code: unreachable ? 'NETWORK_ERROR' : 'HTTP_ERROR',
    title: unreachable ? 'API unreachable' : `HTTP ${res.status}`,
    detail: unreachable ? 'The API server is not responding. Is it running?' : res.statusText,
    ...(requestId ? { requestId } : {}),
  });
}

type SendOptions = Pick<ApiRequest<unknown>, 'method' | 'body' | 'rawBody' | 'signal' | 'headers'>;

/** One HTTP round trip. Network failures become ApiError NETWORK_ERROR (status 0). */
async function send(
  path: string,
  options: SendOptions,
  token: string | undefined,
): Promise<Response> {
  const { method = 'GET', body, rawBody, signal, headers } = options;
  const payload = rawBody
    ? { contentType: rawBody.contentType, data: rawBody.data }
    : body === undefined
      ? undefined
      : { contentType: 'application/json', data: JSON.stringify(body) };
  try {
    return await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': payload.contentType } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(payload ? { body: payload.data } : {}),
      ...(signal ? { signal } : {}),
      // Same origin (Vite/Netlify proxy): the browser attaches the refresh cookie itself,
      // and only to /api/v1/auth/* because of the cookie's Path attribute.
      credentials: 'same-origin',
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      title: 'Network error',
      detail: 'Could not reach the server.',
    });
  }
}

async function parse<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  const result = schema.safeParse(await res.json());
  if (!result.success) {
    throw new ApiError({
      status: res.status,
      code: 'INVALID_RESPONSE',
      title: 'Unexpected response',
      detail: 'The server response did not match the expected format.',
    });
  }
  return result.data;
}

/**
 * Cross-tab mutual exclusion for refreshing. All tabs share ONE refresh cookie, and the
 * server treats a reused (already-rotated) token as theft. If two tabs refreshed at the same
 * moment with the same cookie, the second would look like an attacker and end the session.
 * The Web Locks API makes tabs take turns; each reads the (possibly just-updated) cookie
 * only once it holds the lock.
 */
function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? locks.request('wms-auth-refresh', fn) : fn();
}

let inFlightRefresh: Promise<AuthResponse> | undefined;

/**
 * Exchange the refresh cookie for a new access token (POST /auth/refresh).
 * Single-flight within the tab: concurrent callers (10 queries that all got TOKEN_EXPIRED,
 * or React StrictMode mounting twice) share ONE request instead of racing.
 * On failure the session store becomes anonymous.
 */
export function refreshAccessToken(): Promise<AuthResponse> {
  inFlightRefresh ??= withRefreshLock(async () => {
    const res = await send('/auth/refresh', { method: 'POST' }, undefined);
    return parse(res, AuthResponseSchema);
  })
    .then((auth) => {
      const { accessToken, expiresIn: _expiresIn, ...session } = auth;
      sessionStore.set({ status: 'authenticated', session, accessToken });
      return auth;
    })
    .catch((err: unknown) => {
      // Only a definite "no valid session" signs the user out; a network blip doesn't.
      if (err instanceof ApiError && err.status === 401) {
        const wasSignedIn = sessionStore.get().status === 'authenticated';
        sessionStore.set({ status: 'anonymous', ...(wasSignedIn ? { reason: 'expired' } : {}) });
      }
      throw err;
    })
    .finally(() => {
      inFlightRefresh = undefined;
    });
  return inFlightRefresh;
}

/**
 * Typed fetch wrapper: JSON in, schema-validated JSON out, ApiError on any failure.
 *
 * Silent refresh: if the API answers 401 TOKEN_EXPIRED, refresh once and retry the original
 * request with the new token. The user never notices their 15-minute token expiring.
 */
export async function apiFetch<T>(path: string, request: ApiRequest<T>): Promise<T> {
  const { schema, auth = true, ...options } = request;
  const res = await send(path, options, auth ? getAccessToken() : undefined);

  if (auth && res.status === 401) {
    const error = await toApiError(res);
    if (error.code !== ErrorCode.TOKEN_EXPIRED) {
      sessionStore.set({ status: 'anonymous', reason: 'expired' });
      throw error;
    }
    try {
      await refreshAccessToken();
    } catch {
      throw error; // refresh failed: the store is already anonymous → login page
    }
    return parse(await send(path, options, getAccessToken()), schema);
  }

  return parse(res, schema);
}
