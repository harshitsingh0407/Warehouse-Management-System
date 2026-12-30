import { Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ASN_STATUS_LABELS, ASN_STATUSES, Permission, type AsnSummary } from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Button } from '../../components/ui/button';
import { DataTable, Pager, type Column } from '../../components/ui/data-table';
import { PageHeader } from '../../components/ui/page-header';
import { useAuth } from '../auth/use-auth';
import { useCursorStack } from '../inventory/use-cursor-stack';
import { useAsns } from './api';
import { AsnFormDialog } from './asn-form-dialog';
import { AsnStatusBadge } from './asn-status-badge';

/**
 * Inbound → ASNs: every announced delivery, newest first. Filters live in the URL
 * (?status=ARRIVED) so a dashboard tile or a colleague's link opens the same view.
 */
export function AsnsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [q, setQ] = useState(search.trim());
  const [creating, setCreating] = useState(false);
  const status = params.get('status') ?? '';

  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const filters = { q: q || undefined, status: status || undefined };
  const pager = useCursorStack(JSON.stringify(filters));
  const query = useAsns({ ...filters, cursor: pager.cursor, limit: 25 });

  const columns: Column<AsnSummary>[] = [
    {
      header: 'ASN',
      cell: (a) => (
        <Link
          to={`/inbound/${a.id}`}
          className="font-mono font-medium text-blue-700 hover:underline"
        >
          {a.asnNumber}
        </Link>
      ),
    },
    {
      header: 'Supplier',
      cell: (a) => (
        <div>
          <span className="font-mono">{a.supplier.code}</span>
          <div className="text-xs text-slate-500">{a.supplier.name}</div>
        </div>
      ),
    },
    { header: 'Warehouse', cell: (a) => <span className="font-mono">{a.warehouse.code}</span> },
    { header: 'Expected', cell: (a) => a.expectedDate ?? '—' },
    { header: 'Lines', className: 'text-right tabular-nums', cell: (a) => a.lineCount },
    {
      header: 'Received / expected',
      className: 'text-right tabular-nums',
      cell: (a) => `${a.receivedTotal} / ${a.expectedTotal}`,
    },
    { header: 'Status', cell: (a) => <AsnStatusBadge status={a.status} /> },
  ];

  return (
    <section>
      <PageHeader
        title="Inbound deliveries (ASNs)"
        description="What suppliers announced, and what actually arrived at the dock."
        actions={
          can(Permission.INBOUND_MANAGE) && (
            <Button onClick={() => setCreating(true)}>
              <Plus /> New ASN
            </Button>
          )
        }
      />

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <label className="relative block min-w-60 flex-1">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ASN number or supplier…"
            className="block w-full rounded-lg border-0 bg-white py-2 pr-3 pl-9 text-sm shadow-sm ring-1 ring-slate-300 ring-inset focus:ring-2 focus:ring-blue-600 focus:outline-none"
          />
        </label>
        <select
          aria-label="Status"
          value={status}
          onChange={(e) =>
            setParams(
              (prev) => {
                const next = new URLSearchParams(prev);
                if (e.target.value) next.set('status', e.target.value);
                else next.delete('status');
                return next;
              },
              { replace: true },
            )
          }
          className="rounded-lg border-0 bg-white py-2 pr-8 pl-3 text-sm shadow-sm ring-1 ring-slate-300 ring-inset"
        >
          <option value="">All statuses</option>
          {ASN_STATUSES.map((s) => (
            <option key={s} value={s}>
              {ASN_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </div>

      {query.error && (
        <ErrorPanel
          className="mt-4"
          error={query.error}
          what="the ASNs"
          onRetry={() => void query.refetch()}
          isRetrying={query.isFetching}
        />
      )}
      <div className="mt-4">
        <DataTable
          caption="ASNs"
          columns={columns}
          rows={query.data?.data}
          rowKey={(a) => a.id}
          isLoading={query.isFetching}
          empty={q || status ? 'No ASNs match these filters.' : 'No ASNs yet.'}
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
      <AsnFormDialog open={creating} onClose={() => setCreating(false)} />
    </section>
  );
}
