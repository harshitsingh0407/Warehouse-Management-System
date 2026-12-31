import { useSearchParams } from 'react-router';
import { AUDIT_AREAS, type AuditEntry } from '@wms/shared';
import { Badge } from '../../components/ui/badge';
import { DataTable, Pager, type Column } from '../../components/ui/data-table';
import { ErrorPanel } from '../../components/ui/error-panel';
import { FilterChip } from '../inventory/filter-chip';
import { useCursorStack } from '../inventory/use-cursor-stack';
import { useAuditLog } from './api';
import { actionLabel, dayEndExclusiveIso, dayStartIso, detailsSummary } from './audit-format';

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

const AREA_LABELS: Record<(typeof AUDIT_AREAS)[number], string> = {
  auth: 'Sign-in',
  org: 'Organization & members',
  'master-data': 'Master data',
  import: 'CSV import',
  inbound: 'Inbound',
  outbound: 'Outbound',
  counts: 'Cycle counts',
  task: 'Tasks',
};

const inputClass =
  'rounded-md border-0 bg-white py-2 pr-3 pl-3 text-sm shadow-sm ring-1 ring-slate-300 ring-inset focus:ring-2 focus:ring-blue-600 focus:outline-none';

/**
 * Audit log (Phase 10, audit:read: managers and admins). Read-only: who did what, when, and
 * from which request. Newest first, keyset "Next" (the log only grows; no page counts).
 *
 * Filters live in the URL so a filtered view can be linked: ?action=inbound&from=2026-12-21
 * &actorUserId=… . Clicking a person filters to their actions. Each row's request id is the
 * same id the API logs carry, so an entry here leads straight to the technical log line.
 */
export function AuditPage() {
  const [params, setParams] = useSearchParams();
  const action = params.get('action') ?? '';
  const fromDay = params.get('from') ?? '';
  const toDay = params.get('to') ?? '';
  const actorUserId = params.get('actorUserId') ?? '';
  const entityType = params.get('entityType') ?? '';
  const entityId = params.get('entityId') ?? '';

  const setParam = (key: string, value: string, extra: Record<string, string> = {}) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries({ [key]: value, ...extra })) {
          if (v) next.set(k, v);
          else next.delete(k);
        }
        return next;
      },
      { replace: true },
    );

  const filters = {
    action: action || undefined,
    from: fromDay ? dayStartIso(fromDay) : undefined,
    to: toDay ? dayEndExclusiveIso(toDay) : undefined,
    actorUserId: actorUserId || undefined,
    entityType: entityType || undefined,
    entityId: entityId || undefined,
  };
  const pager = useCursorStack(JSON.stringify(filters));
  const query = useAuditLog({ ...filters, cursor: pager.cursor, limit: 50 });

  const columns: Column<AuditEntry>[] = [
    {
      header: 'When',
      className: 'whitespace-nowrap text-slate-600',
      cell: (e) => timeFormat.format(new Date(e.createdAt)),
    },
    {
      header: 'Action',
      cell: (e) => (
        <Badge tone={e.action.endsWith('failed') || e.action.includes('reuse') ? 'red' : 'neutral'}>
          {actionLabel(e.action)}
        </Badge>
      ),
    },
    {
      header: 'Who',
      cell: (e) =>
        e.actor ? (
          <button
            type="button"
            className="text-left text-blue-700 underline-offset-2 hover:underline"
            title={`Show only ${e.actor.name}'s actions`}
            onClick={() => setParam('actorUserId', e.actor!.id)}
          >
            {e.actor.name}
          </button>
        ) : (
          <span className="text-slate-500">System / unknown</span>
        ),
    },
    {
      header: 'What',
      cell: (e) => (
        <div className="text-sm">
          {e.entityType && (
            <span className="text-slate-700">
              {e.entityType}
              {e.entityId && (
                <span className="ml-1 font-mono text-xs text-slate-500">
                  {e.entityId.slice(-8)}
                </span>
              )}
            </span>
          )}
          {detailsSummary(e.details) && (
            <div className="text-xs text-slate-500">{detailsSummary(e.details)}</div>
          )}
        </div>
      ),
    },
    {
      header: 'Request',
      className: 'whitespace-nowrap',
      cell: (e) =>
        e.requestId ? (
          <code className="font-mono text-xs text-slate-500" title={e.requestId}>
            {e.requestId.slice(0, 8)}
          </code>
        ) : (
          '—'
        ),
    },
  ];

  const anyFilter = Object.values(filters).some(Boolean);

  return (
    <section>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>
        <p className="mt-1 text-sm text-slate-600">
          Who did what, and when: sign-ins, changes to master data, receiving, shipping, counts and
          approvals. Newest first. Entries can't be changed or deleted.
        </p>
      </div>

      <div className="mt-6 flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="block font-medium text-slate-800">Area</span>
          <select
            value={action}
            onChange={(e) => setParam('action', e.target.value)}
            className={`mt-1 pr-8 ${inputClass}`}
          >
            <option value="">All areas</option>
            {AUDIT_AREAS.map((a) => (
              <option key={a} value={a}>
                {AREA_LABELS[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="block font-medium text-slate-800">From</span>
          <input
            type="date"
            value={fromDay}
            max={toDay || undefined}
            onChange={(e) => setParam('from', e.target.value)}
            className={`mt-1 ${inputClass}`}
          />
        </label>
        <label className="text-sm">
          <span className="block font-medium text-slate-800">To (inclusive)</span>
          <input
            type="date"
            value={toDay}
            min={fromDay || undefined}
            onChange={(e) => setParam('to', e.target.value)}
            className={`mt-1 ${inputClass}`}
          />
        </label>
        {actorUserId && (
          <FilterChip
            label="Person"
            // The URL holds only the id (no names in browser history); the name comes from the rows.
            value={
              query.data?.data.find((e) => e.actor?.id === actorUserId)?.actor?.name ?? 'selected'
            }
            onClear={() => setParam('actorUserId', '')}
          />
        )}
        {(entityType || entityId) && (
          <FilterChip
            label={entityType || 'Record'}
            value={entityId ? entityId.slice(-8) : 'all'}
            onClear={() => setParam('entityType', '', { entityId: '' })}
          />
        )}
      </div>

      {query.error && (
        <ErrorPanel
          className="mt-4"
          error={query.error}
          what="the audit log"
          onRetry={() => void query.refetch()}
          isRetrying={query.isFetching}
        />
      )}

      <div className="mt-4">
        <DataTable
          caption="Audit log entries"
          columns={columns}
          rows={query.data?.data}
          rowKey={(e) => e.id}
          isLoading={query.isFetching}
          empty={anyFilter ? 'No entries match these filters.' : 'Nothing has been recorded yet.'}
        />
        <Pager
          page={pager.page}
          hasPrevious={pager.hasPrevious}
          hasNext={Boolean(query.data?.page.nextCursor)}
          onPrevious={pager.previous}
          onNext={() => {
            const cursor = query.data?.page.nextCursor;
            if (cursor) pager.next(cursor);
          }}
        />
      </div>
    </section>
  );
}
