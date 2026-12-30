import type { ReactNode } from 'react';
import { ApiError } from '../../lib/api-client';
import { useHealth } from './use-health';

type Tone = 'ok' | 'warn' | 'down' | 'idle';

const toneClasses: Record<Tone, string> = {
  ok: 'bg-emerald-100 text-emerald-800 ring-emerald-600/20',
  warn: 'bg-amber-100 text-amber-800 ring-amber-600/20',
  down: 'bg-red-100 text-red-800 ring-red-600/20',
  idle: 'bg-slate-100 text-slate-700 ring-slate-500/20',
};

function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${toneClasses[tone]}`}
    >
      {children}
    </span>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between border-b border-slate-100 py-3 last:border-0">
      <dt className="text-sm text-slate-600">{label}</dt>
      <dd className="text-sm font-medium">{children}</dd>
    </div>
  );
}

/**
 * Walking-skeleton page: proves the whole chain works end to end —
 * React → TanStack Query → fetch /api/v1/health → Vite proxy → Express → PostgreSQL → back.
 */
export function StatusPage() {
  const { data: lastData, error, isPending, isFetching, dataUpdatedAt } = useHealth();
  // TanStack Query keeps the last successful data when a refetch fails. While the API is
  // unreachable we must not show that stale data as if it were current: treat it as unknown.
  const data = error ? undefined : lastData;

  const apiTone: Tone = isPending ? 'idle' : error ? 'down' : 'ok';
  const dbTone: Tone = !data ? 'idle' : data.checks.database.status === 'up' ? 'ok' : 'down';

  return (
    <section>
      <div className="mb-6 flex items-end justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">System status</h1>
          <p className="mt-1 text-sm text-slate-600">
            Live connectivity check across every layer. Refreshes every 10 seconds.
          </p>
        </div>
        <span className="text-xs text-slate-500">
          {isFetching
            ? 'Checking…'
            : dataUpdatedAt
              ? `Updated ${new Date(dataUpdatedAt).toLocaleTimeString()}`
              : ''}
        </span>
      </div>

      <dl className="rounded-xl border border-slate-200 bg-white shadow-sm px-5 shadow-sm">
        <Row label="Web app">
          <Badge tone="ok">Running</Badge>
        </Row>
        <Row label="API">
          <Badge tone={apiTone}>
            {isPending ? 'Checking…' : error ? 'Unreachable' : 'Reachable'}
          </Badge>
        </Row>
        <Row label="Database">
          <Badge tone={dbTone}>
            {!data
              ? '—'
              : data.checks.database.status === 'up'
                ? `Up · ${data.checks.database.latencyMs ?? '?'} ms`
                : 'Down'}
          </Badge>
        </Row>
        {data && (
          <>
            <Row label="Overall">
              <Badge tone={data.status === 'ok' ? 'ok' : 'warn'}>
                {data.status === 'ok' ? 'OK' : 'Degraded'}
              </Badge>
            </Row>
            <Row label="API version">{data.version}</Row>
            <Row label="Environment">{data.environment}</Row>
            <Row label="API uptime">{data.uptimeSeconds}s</Row>
          </>
        )}
      </dl>

      {data?.checks.database.error && (
        <p className="mt-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
          Database check failed: <code>{data.checks.database.error}</code>
        </p>
      )}

      {error && (
        <div className="mt-4 rounded-md bg-red-50 p-3 text-sm text-red-900">
          <p className="font-medium">
            {error instanceof ApiError ? error.message : 'Unexpected error'}
          </p>
          {error instanceof ApiError && (
            <p className="mt-1 text-xs text-red-700">
              code: {error.code}
              {error.requestId ? ` · requestId: ${error.requestId}` : ''}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
