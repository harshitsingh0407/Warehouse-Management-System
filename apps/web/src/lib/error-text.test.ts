import { describe, expect, it } from 'vitest';
import { ApiError } from './api-client';
import { actionErrorText, describeError } from './error-text';

const apiError = (
  status: number,
  code: string,
  extra: { detail?: string; requestId?: string } = {},
  retryAfter?: number,
) => new ApiError({ status, code, title: code, ...extra }, retryAfter);

describe('describeError', () => {
  it('explains an unreachable server and offers retry', () => {
    const d = describeError(apiError(0, 'NETWORK_ERROR'));
    expect(d).toMatchObject({ title: "Can't reach the server", retryable: true });
  });

  it("uses the server's words and Retry-After for a busy database", () => {
    const d = describeError(apiError(503, 'DATABASE_TIMEOUT', { requestId: 'req-1' }, 5));
    expect(d.title).toBe('The server is busy');
    expect(d.detail).toBe('Nothing was changed. Try again in 5 seconds.');
    expect(d.requestId).toBe('req-1');
  });

  it('tells the user how long to wait when rate limited', () => {
    expect(describeError(apiError(429, 'RATE_LIMITED', {}, 60)).detail).toContain(
      'Wait 60 seconds',
    );
  });

  it('does not offer retry for "no access" or "not found"', () => {
    expect(describeError(apiError(403, 'FORBIDDEN')).retryable).toBe(false);
    expect(describeError(apiError(404, 'NOT_FOUND')).retryable).toBe(false);
  });

  it('never shows internals for a 500, but keeps the reference', () => {
    const d = describeError(
      apiError(500, 'INTERNAL_ERROR', { detail: 'stack…', requestId: 'r-9' }),
    );
    expect(d.title).toBe('Something went wrong on the server');
    expect(d.detail).not.toContain('stack');
    expect(d.requestId).toBe('r-9');
  });

  it('handles non-API errors (a crash in our own code)', () => {
    expect(describeError(new TypeError('x is undefined'), 'the stock list').detail).toContain(
      'The stock list could not be shown',
    );
  });
});

describe('actionErrorText', () => {
  it("shows a business rule's own message", () => {
    expect(actionErrorText(apiError(422, 'INSUFFICIENT_STOCK', { detail: 'Only 3 left.' }))).toBe(
      'Only 3 left.',
    );
  });
  it('adds advice for transient failures', () => {
    expect(actionErrorText(apiError(503, 'TRANSIENT_CONFLICT', {}, 1))).toMatch(
      /^The server is busy\./,
    );
  });
});
