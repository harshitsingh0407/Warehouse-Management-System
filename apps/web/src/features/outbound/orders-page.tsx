import { Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ORDER_STATUS_LABELS, ORDER_STATUSES, Permission, type OrderSummary } from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Button } from '../../components/ui/button';
import { DataTable, Pager, type Column } from '../../components/ui/data-table';
import { PageHeader } from '../../components/ui/page-header';
import { useAuth } from '../auth/use-auth';
import { useCursorStack } from '../inventory/use-cursor-stack';
import { useOrders } from './api';
import { OrderFormDialog } from './order-form-dialog';
import { OrderStatusBadge } from './order-status-badge';

/**
 * Outbound → Sales orders, newest first. Filters live in the URL (?status=PICKING) so a link
 * or a dashboard tile opens the same view.
 */
export function OrdersPage() {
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
  const query = useOrders({ ...filters, cursor: pager.cursor, limit: 25 });

  const columns: Column<OrderSummary>[] = [
    {
      header: 'Order',
      cell: (o) => (
        <Link
          to={`/outbound/${o.id}`}
          className="font-mono font-medium text-blue-700 hover:underline"
        >
          {o.orderNumber}
        </Link>
      ),
    },
    {
      header: 'Customer',
      cell: (o) => (
        <div>
          <span className="font-mono">{o.customer.code}</span>
          <div className="text-xs text-slate-500">{o.customer.name}</div>
        </div>
      ),
    },
    { header: 'Warehouse', cell: (o) => <span className="font-mono">{o.warehouse.code}</span> },
    { header: 'Ship by', cell: (o) => o.shipBy ?? '—' },
    { header: 'Lines', className: 'text-right tabular-nums', cell: (o) => o.lineCount },
    {
      header: 'Allocated / ordered',
      className: 'text-right tabular-nums',
      cell: (o) => `${o.allocatedTotal} / ${o.orderedTotal}`,
    },
    { header: 'Status', cell: (o) => <OrderStatusBadge status={o.status} /> },
  ];

  return (
    <section>
      <PageHeader
        title="Sales orders"
        description="What customers ordered: reserve the stock, pick it, ship it."
        actions={
          can(Permission.OUTBOUND_MANAGE) && (
            <Button onClick={() => setCreating(true)}>
              <Plus /> New order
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
            placeholder="Search order number or customer…"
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
          {ORDER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {ORDER_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </div>

      {query.error && (
        <ErrorPanel
          className="mt-4"
          error={query.error}
          what="the orders"
          onRetry={() => void query.refetch()}
          isRetrying={query.isFetching}
        />
      )}
      <div className="mt-4">
        <DataTable
          caption="Sales orders"
          columns={columns}
          rows={query.data?.data}
          rowKey={(o) => o.id}
          isLoading={query.isFetching}
          empty={q || status ? 'No orders match these filters.' : 'No orders yet.'}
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
      <OrderFormDialog open={creating} onClose={() => setCreating(false)} />
    </section>
  );
}
