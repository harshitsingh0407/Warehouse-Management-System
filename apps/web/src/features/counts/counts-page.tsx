import { Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { COUNT_STATUS_LABELS, COUNT_STATUSES, Permission, type CountSummary } from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Button } from '../../components/ui/button';
import { DataTable, Pager, type Column } from '../../components/ui/data-table';
import { useAuth } from '../auth/use-auth';
import { useCursorStack } from '../inventory/use-cursor-stack';
import { useCounts } from './api';
import { CountFormDialog } from './count-form-dialog';
import { CountStatusBadge } from './count-status-badge';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Inventory → Cycle counts, newest first. The Stock page's "Count" action links here with
 * ?newBin=…&newBinCode=… so the New count dialog opens with that bin already chosen.
 */
export function CountsPage() {
  const { can } = useAuth();
  const canCreate = can(Permission.COUNTS_APPROVE);
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [q, setQ] = useState(search.trim());
  const status = params.get('status') ?? '';
  const newBin = params.get('newBin');
  const newBinCode = params.get('newBinCode');
  const [creating, setCreating] = useState(Boolean(newBin) && canCreate);

  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const setParam = (updates: Record<string, string | null>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(updates)) {
          if (v) next.set(k, v);
          else next.delete(k);
        }
        return next;
      },
      { replace: true },
    );

  const filters = { q: q || undefined, status: status || undefined };
  const pager = useCursorStack(JSON.stringify(filters));
  const query = useCounts({ ...filters, cursor: pager.cursor, limit: 25 });

  const columns: Column<CountSummary>[] = [
    {
      header: 'Count',
      cell: (c) => (
        <Link
          to={`/counts/${c.id}`}
          className="font-mono font-medium text-blue-700 hover:underline"
        >
          {c.countNumber}
        </Link>
      ),
    },
    { header: 'Warehouse', cell: (c) => <span className="font-mono">{c.warehouse.code}</span> },
    {
      header: 'Bins counted',
      className: 'text-right tabular-nums',
      cell: (c) => `${c.countedBins} / ${c.binCount}`,
    },
    { header: 'Created by', cell: (c) => c.createdBy ?? '—' },
    { header: 'Created', cell: (c) => when.format(new Date(c.createdAt)) },
    { header: 'Status', cell: (c) => <CountStatusBadge status={c.status} /> },
  ];

  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Cycle counts</h1>
          <p className="mt-1 text-sm text-slate-600">
            Count a few bins at a time, compare with the system, and correct the differences.
          </p>
        </div>
        {canCreate && (
          <Button onClick={() => setCreating(true)}>
            <Plus /> New count
          </Button>
        )}
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <label className="relative block min-w-60 flex-1">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search count number, e.g. CC-0001…"
            className="block w-full rounded-lg border-0 bg-white py-2 pr-3 pl-9 text-sm shadow-sm ring-1 ring-slate-300 ring-inset focus:ring-2 focus:ring-blue-600 focus:outline-none"
          />
        </label>
        <select
          aria-label="Status"
          value={status}
          onChange={(e) => setParam({ status: e.target.value || null })}
          className="rounded-lg border-0 bg-white py-2 pr-8 pl-3 text-sm shadow-sm ring-1 ring-slate-300 ring-inset"
        >
          <option value="">All statuses</option>
          {COUNT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {COUNT_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </div>

      {query.error && (
        <ErrorPanel
          className="mt-4"
          error={query.error}
          what="the counts"
          onRetry={() => void query.refetch()}
          isRetrying={query.isFetching}
        />
      )}
      <div className="mt-4">
        <DataTable
          caption="Cycle counts"
          columns={columns}
          rows={query.data?.data}
          rowKey={(c) => c.id}
          isLoading={query.isFetching}
          empty={q || status ? 'No counts match these filters.' : 'No counts yet.'}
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
      {canCreate && (
        <CountFormDialog
          open={creating}
          initialBins={newBin && newBinCode ? [{ id: newBin, code: newBinCode }] : []}
          onClose={() => {
            setCreating(false);
            setParam({ newBin: null, newBinCode: null });
          }}
        />
      )}
    </section>
  );
}
