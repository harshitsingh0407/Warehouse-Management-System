import { ApiError } from './api-client';

/**
 * Turn any error into words for a person (Phase 10). One place decides how each kind of failure
 * is explained, so every screen says the same thing for the same problem:
 *
 *   title      short headline ("Can't reach the server")
 *   detail     what happened / what to do, safe to show (never a stack trace)
 *   retryable  would pressing Retry plausibly help? (no for 403/404/400)
 *   requestId  the reference support can search the logs for, when the server gave one
 */
export interface ErrorDescription {
  title: string;
  detail: string;
  retryable: boolean;
  requestId: string | undefined;
}

export function describeError(error: unknown, what = 'this page'): ErrorDescription {
  if (!(error instanceof ApiError)) {
    return {
      title: 'Something went wrong',
      detail: `${capitalise(what)} could not be shown. Try again; if it keeps happening, reload the page.`,
      retryable: true,
      requestId: undefined,
    };
  }
  const requestId = error.requestId;
  const wait = error.retryAfterSeconds;
  switch (error.code) {
    case 'NETWORK_ERROR':
      return {
        title: "Can't reach the server",
        detail: 'Check the network connection. We keep trying in the background.',
        retryable: true,
        requestId,
      };
    case 'DATABASE_TIMEOUT':
    case 'TRANSIENT_CONFLICT':
    case 'SERVICE_UNAVAILABLE':
      return {
        title: 'The server is busy',
        detail:
          error.detail ??
          `Nothing was changed. Try again in ${wait ? seconds(wait) : 'a few seconds'}.`,
        retryable: true,
        requestId,
      };
    case 'RATE_LIMITED':
      return {
        title: 'Too many requests',
        detail: `You are going faster than the server allows. Wait ${wait ? seconds(wait) : 'a minute'}, then try again.`,
        retryable: true,
        requestId,
      };
    case 'FORBIDDEN':
      return {
        title: 'No access',
        detail:
          error.detail ?? 'Your role does not allow this. Ask an administrator if you need it.',
        retryable: false,
        requestId,
      };
    case 'NOT_FOUND':
      return {
        title: 'Not found',
        detail: 'It may have been removed, or the link is wrong.',
        retryable: false,
        requestId,
      };
    case 'INVALID_RESPONSE':
      return {
        title: 'Unexpected answer from the server',
        detail: 'The app and the server may be on different versions. Reload the page.',
        retryable: true,
        requestId,
      };
    default:
      if (error.status >= 500) {
        return {
          title: 'Something went wrong on the server',
          detail:
            'It has been logged. Try again; if it keeps happening, quote the reference below.',
          retryable: true,
          requestId,
        };
      }
      return {
        title: `Could not load ${what}`,
        detail: error.detail ?? error.message,
        retryable: error.status >= 500 || error.status === 0,
        requestId,
      };
  }
}

/** A short line for toasts after a failed action (Save, Confirm…). */
export function actionErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'RATE_LIMITED' || error.status === 503 || error.code === 'NETWORK_ERROR') {
      const d = describeError(error);
      return `${d.title}. ${d.detail}`;
    }
    return error.detail ?? error.message;
  }
  return 'Something went wrong. Try again.';
}

function seconds(n: number): string {
  return n === 1 ? '1 second' : n < 90 ? `${n} seconds` : `${Math.round(n / 60)} minutes`;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
