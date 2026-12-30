import { z } from 'zod';

/**
 * Browser error report (Phase 10, ADR-0029): POST /api/v1/client-errors.
 *
 * When a screen crashes or a request fails unexpectedly, the browser sends this so the error
 * lands in the SAME logs as API errors, linked by `requestId` when there is one. Every field is
 * size-capped: the endpoint is reachable without signing in (a crash can happen on the login
 * page), so it must not be a way to fill the logs with megabytes.
 *
 * Never put form contents, tokens or personal data in here: message, where, and which request.
 */
export const CLIENT_ERROR_KINDS = ['render', 'unhandled', 'api', 'chunk'] as const;
export type ClientErrorKind = (typeof CLIENT_ERROR_KINDS)[number];

export const ClientErrorReportSchema = z.object({
  kind: z.enum(CLIENT_ERROR_KINDS),
  message: z.string().trim().min(1).max(1000),
  /** Stack trace, first lines only. */
  stack: z.string().max(4000).optional(),
  /** Path of the page (no query string: it can contain search terms). */
  path: z.string().max(300),
  /** requestId of the failed API call, when the error came from one. */
  requestId: z.string().max(100).optional(),
  /** HTTP status of the failed API call. */
  status: z.number().int().min(0).max(599).optional(),
  /** Version of the web app that crashed (build id). */
  release: z.string().max(60).optional(),
});
export type ClientErrorReport = z.infer<typeof ClientErrorReportSchema>;

export const CLIENT_ERRORS_PATH = '/api/v1/client-errors';
