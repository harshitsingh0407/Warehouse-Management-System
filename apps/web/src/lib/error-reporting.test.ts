import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api-client';
import {
  isChunkLoadError,
  reportClientError,
  resetErrorReporting,
  shouldReportApiError,
} from './error-reporting';

describe('reportClientError', () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));

  beforeEach(() => {
    resetErrorReporting();
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', { location: { pathname: '/inventory/stock', search: '?q=secret' } });
  });
  afterEach(() => vi.unstubAllGlobals());

  const sentBodies = () =>
    fetchMock.mock.calls.map((call) => {
      const init = (call as unknown as [string, RequestInit])[1];
      return JSON.parse(init.body as string) as Record<string, unknown>;
    });

  it('sends kind, message, path (no query string) and request id, without cookies', () => {
    reportClientError({
      kind: 'api',
      message: 'INTERNAL_ERROR: boom',
      requestId: 'req-1',
      status: 500,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/client-errors');
    expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit' });
    expect(sentBodies()[0]).toEqual({
      kind: 'api',
      message: 'INTERNAL_ERROR: boom',
      path: '/inventory/stock',
      requestId: 'req-1',
      status: 500,
    });
    expect(JSON.stringify(sentBodies())).not.toContain('secret');
  });

  it('sends the same error once a minute, and at most 10 per page load', () => {
    reportClientError({ kind: 'render', message: 'same' });
    reportClientError({ kind: 'render', message: 'same' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) reportClientError({ kind: 'unhandled', message: `e${i}` });
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });

  it('trims long stacks and never throws', () => {
    const stack = Array.from({ length: 50 }, (_, i) => `    at frame${i} (app.js:1:${i})`).join(
      '\n',
    );
    reportClientError({ kind: 'render', message: 'x', stack });
    expect((sentBodies()[0]!.stack as string).split('\n')).toHaveLength(15);
    fetchMock.mockImplementationOnce(() => {
      throw new Error('fetch exploded');
    });
    expect(() => reportClientError({ kind: 'render', message: 'y' })).not.toThrow();
  });
});

describe('shouldReportApiError', () => {
  const err = (status: number, code: string) => new ApiError({ status, code, title: code });
  it('reports server failures and broken contracts, not expected 4xx or network drops', () => {
    expect(shouldReportApiError(err(500, 'INTERNAL_ERROR'))).toBe(true);
    expect(shouldReportApiError(err(200, 'INVALID_RESPONSE'))).toBe(true);
    expect(shouldReportApiError(err(422, 'INSUFFICIENT_STOCK'))).toBe(false);
    expect(shouldReportApiError(err(0, 'NETWORK_ERROR'))).toBe(false);
    expect(shouldReportApiError(new Error('not an api error'))).toBe(false);
  });
});

describe('isChunkLoadError', () => {
  it('recognises the browsers’ "page code is gone" messages', () => {
    expect(
      isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/x.js')),
    ).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
  });
});
