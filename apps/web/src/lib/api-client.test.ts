import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { safeReturnTo } from '../features/auth/return-to';
import { ApiError, apiFetch, refreshAccessToken } from './api-client';
import { getAccessToken, sessionStore } from './session-store';

const Thing = z.object({ id: z.string() });

function mockFetch(response: Response | Error) {
  const fn = vi.fn(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('apiFetch', () => {
  it('calls the same-origin /api/v1 path and returns schema-validated data', async () => {
    const fetchMock = mockFetch(Response.json({ id: 'a1', extra: true }));

    await expect(apiFetch('/things/a1', { schema: Thing })).resolves.toEqual({ id: 'a1' });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/things/a1',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('turns a problem+json response into an ApiError with code, detail and field errors', async () => {
    mockFetch(
      Response.json(
        {
          type: 'https://wms.local/problems/validation-failed',
          title: 'Validation failed',
          status: 400,
          code: 'VALIDATION_FAILED',
          detail: 'One or more fields are invalid.',
          requestId: 'req-123',
          errors: [{ path: 'body.qty', message: 'Too small' }],
        },
        { status: 400, headers: { 'Content-Type': 'application/problem+json' } },
      ),
    );

    const err = await apiFetch('/x', { schema: Thing }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION_FAILED', requestId: 'req-123' });
    expect((err as ApiError).fieldErrors).toEqual([{ path: 'body.qty', message: 'Too small' }]);
  });

  it('reports NETWORK_ERROR when the proxy answers 502 (API down)', async () => {
    mockFetch(new Response('Bad Gateway', { status: 502 }));
    await expect(apiFetch('/x', { schema: Thing })).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      status: 502,
    });
  });

  it('reports NETWORK_ERROR when fetch itself fails', async () => {
    mockFetch(new TypeError('Failed to fetch'));
    await expect(apiFetch('/x', { schema: Thing })).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      status: 0,
    });
  });

  it('rejects a 200 response that breaks the shared contract', async () => {
    mockFetch(Response.json({ wrong: 1 }));
    await expect(apiFetch('/x', { schema: Thing })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });
});

describe('auth: bearer token, silent refresh, single-flight', () => {
  const session = {
    user: { id: '0190f0a0-0000-7000-8000-000000000001', email: 'a@x.test', displayName: 'A' },
    organization: { id: '0190f0a0-0000-7000-8000-000000000002', code: 'ACME', name: 'Acme' },
    role: 'viewer' as const,
    permissions: ['inventory:read' as const],
    mustChangePassword: false,
    passwordChangedAt: null,
  };
  const problem = (status: number, code: string) =>
    Response.json(
      { type: 'about:blank', title: 't', status, code },
      { status, headers: { 'Content-Type': 'application/problem+json' } },
    );
  const authOk = (token: string) =>
    Response.json({ ...session, accessToken: token, expiresIn: 900 });

  beforeEach(() => {
    sessionStore.set({ status: 'authenticated', session, accessToken: 'old-token' });
  });

  it('sends the access token as a Bearer header', async () => {
    const fetchMock = mockFetch(Response.json({ id: 'a1' }));
    await apiFetch('/things', { schema: Thing });
    const init = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init[1].headers as Record<string, string>).Authorization).toBe('Bearer old-token');
  });

  it('on TOKEN_EXPIRED: refreshes once, then retries with the new token', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(problem(401, 'TOKEN_EXPIRED'))
      .mockResolvedValueOnce(authOk('new-token'))
      .mockResolvedValueOnce(Response.json({ id: 'a1' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiFetch('/things', { schema: Thing })).resolves.toEqual({ id: 'a1' });
    const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
    expect(calls.map((c) => c[0])).toEqual([
      '/api/v1/things',
      '/api/v1/auth/refresh',
      '/api/v1/things',
    ]);
    expect((calls[2]![1].headers as Record<string, string>).Authorization).toBe('Bearer new-token');
    expect(getAccessToken()).toBe('new-token');
  });

  it('signs out (expired) when the refresh itself is rejected', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(problem(401, 'TOKEN_EXPIRED'))
        .mockResolvedValueOnce(problem(401, 'SESSION_EXPIRED')),
    );
    await expect(apiFetch('/things', { schema: Thing })).rejects.toMatchObject({
      code: 'TOKEN_EXPIRED',
    });
    expect(sessionStore.get()).toEqual({ status: 'anonymous', reason: 'expired' });
  });

  it('shares one refresh between concurrent callers', async () => {
    const fetchMock = mockFetch(authOk('t2'));
    // fetch returns the same Response object; clone per call so the body can be read each time
    fetchMock.mockImplementation(() => Promise.resolve(authOk('t2')));
    await Promise.all([refreshAccessToken(), refreshAccessToken(), refreshAccessToken()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('safeReturnTo (open-redirect guard)', () => {
  it.each([
    ['/members?x=1', '/members?x=1'],
    [null, '/'],
    ['https://evil.example', '/'],
    ['//evil.example', '/'],
    ['/\\evil.example', '/'],
  ])('%s → %s', (input, expected) => {
    expect(safeReturnTo(input)).toBe(expected);
  });
});
