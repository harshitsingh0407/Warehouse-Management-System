import {
  CLIENT_ERRORS_PATH,
  ClientErrorReportSchema,
  type ClientErrorKind,
  type ClientErrorReport,
} from '@wms/shared';
import { ApiError } from './api-client';
import { getAccessToken } from './session-store';

/**
 * Browser error reporting (Phase 10, ADR-0029).
 *
 * A crash in someone's browser is invisible to us unless the browser tells the server. This
 * sends a small report to POST /api/v1/client-errors, which writes it into the API's own logs
 * (with the user and organization when signed in, and the requestId of the failed call), so
 * one search finds both sides of a problem. Phase 11 can forward the same reports to Sentry.
 *
 * Rules, because this code runs exactly when things are already going wrong:
 *   - never throw, never show anything, never retry: reporting must not cause a second error;
 *   - no personal data: message, stack, page PATH (no query string), request id, status;
 *   - de-duplicate (same message within a minute is sent once) and cap per page load, so a
 *     render loop can't send thousands of reports.
 */

const MAX_REPORTS_PER_PAGE_LOAD = 10;
const DUPLICATE_WINDOW_MS = 60_000;
let sent = 0;
const lastSentAt = new Map<string, number>();

const RELEASE = (import.meta.env['VITE_APP_VERSION'] as string | undefined) ?? undefined;

export interface ErrorReportInput {
  kind: ClientErrorKind;
  message: string;
  stack?: string | undefined;
  requestId?: string | undefined;
  status?: number | undefined;
}

/** For tests: forget what was sent. */
export function resetErrorReporting(): void {
  sent = 0;
  lastSentAt.clear();
}

export function reportClientError(input: ErrorReportInput): void {
  try {
    const key = `${input.kind}|${input.message}`;
    const now = Date.now();
    const previous = lastSentAt.get(key);
    if (previous !== undefined && now - previous < DUPLICATE_WINDOW_MS) return;
    if (sent >= MAX_REPORTS_PER_PAGE_LOAD) return;

    const candidate: ClientErrorReport = {
      kind: input.kind,
      message: input.message.slice(0, 1000) || 'Unknown error',
      path: window.location.pathname.slice(0, 300),
      ...(input.stack
        ? { stack: input.stack.split('\n').slice(0, 15).join('\n').slice(0, 4000) }
        : {}),
      ...(input.requestId ? { requestId: input.requestId.slice(0, 100) } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(RELEASE ? { release: RELEASE.slice(0, 60) } : {}),
    };
    const report = ClientErrorReportSchema.safeParse(candidate);
    if (!report.success) return;

    sent++;
    lastSentAt.set(key, now);
    const token = getAccessToken();
    // keepalive: the report still goes out if the page is being closed or reloaded.
    void fetch(CLIENT_ERRORS_PATH, {
      method: 'POST',
      keepalive: true,
      credentials: 'omit', // never send the refresh cookie here
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(report.data),
    }).catch(() => undefined);
  } catch {
    // Reporting is best effort by design.
  }
}

/**
 * Which failed API calls are worth reporting: the unexpected ones. A 4xx is the API working as
 * designed (validation, permissions, business rules) and the user already sees the message;
 * a network drop is the user's connection. 5xx and "the response didn't match the contract"
 * mean something is wrong on our side.
 */
export function shouldReportApiError(err: unknown): err is ApiError {
  if (!(err instanceof ApiError)) return false;
  if (err.code === 'INVALID_RESPONSE') return true;
  if (err.code === 'NETWORK_ERROR') return false;
  return err.status >= 500;
}

export function reportApiError(err: ApiError): void {
  reportClientError({
    kind: 'api',
    message: `${err.code}: ${err.message}`,
    requestId: err.requestId,
    status: err.status,
  });
}

/** A lazy page's code could not be downloaded: almost always a new deployment replaced it. */
export function isChunkLoadError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(
    message,
  );
}

/**
 * Catch what no React error boundary sees: errors thrown in event handlers, timers and promise
 * chains nobody awaited. Call once at start-up.
 */
export function installGlobalErrorReporting(): void {
  window.addEventListener('error', (event) => {
    const err: unknown = event.error;
    reportClientError({
      kind: isChunkLoadError(err ?? event.message) ? 'chunk' : 'unhandled',
      message: err instanceof Error ? err.message : event.message,
      stack: err instanceof Error ? err.stack : undefined,
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event.reason;
    if (reason instanceof DOMException && reason.name === 'AbortError') return; // cancelled fetch
    if (reason instanceof ApiError) {
      if (shouldReportApiError(reason)) reportApiError(reason);
      return;
    }
    reportClientError({
      kind: isChunkLoadError(reason) ? 'chunk' : 'unhandled',
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });
}
