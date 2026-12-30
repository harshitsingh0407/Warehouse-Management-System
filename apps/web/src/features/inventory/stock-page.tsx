import {
  ArrowRightLeft,
  ClipboardCheck,
  History,
  Plus,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Permission, type Balance } from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { DataTable, Pager, type Column } from '../../components/ui/data-table';
import { PageHeader } from '../../components/ui/page-header';
import { useAuth } from '../auth/use-auth';
import { useResourceList } from '../master-data/api';
import { useBalances } from './api';
import { FilterChip } from './filter-chip';
import { historyLink } from './links';
import { StockActionDialog, type StockAction } from './stock-dialogs';
import { useCursorStack } from './use-cursor-stack';

/**
 * Stock on hand: one row per bin × item, from inventory_balances (fast: no summing of the
 * ledger). Filters live in the URL, so the scan page and other screens can link here already
 * filtered (?locationId=…&locationCode=A-01-02). Rows offer History, Move and Adjust.
 */
export function StockPage() {
  const { can } = useAuth();
  const canAdjust = can(Permission.INVENTORY_ADJUST);
  const canMove = can(Permission.INVENTORY_MOVE);
  const canCount = can(Permission.COUNTS_APPROVE);
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [q, setQ] = useState(search.trim());
  const [action, setAction] = useState<StockAction>(null);
  const warehouses = useResourceList('warehouses', { limit: 100 });

  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const warehouseId = params.get('warehouseId') ?? '';
  const locationId = params.get('locationId') ?? '';
  const itemId = params.get('itemId') ?? '';
  const showEmpty = params.get('showEmpty') === 'true';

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

  const filters = {
    q: q || undefined,
    warehouseId: warehouseId || undefined,
    locationId: locationId || undefined,
    itemId: itemId || undefined,
    hideZero: !showEmpty,
  };
  const pager = useCursorStack(JSON.stringify(filters));
  const query = useBalances({ ...filters, cursor: pager.cursor, limit: 25 });

  const columns: Column<Balance>[] = [
    {
      header: 'Bin',
      cell: (b) => (
        <div>
          <span className="font-mono font-medium">{b.locationCode}</span>
          {b.locationType !== 'STORAGE' && (
            <span className="ml-2">
              <Badge tone={b.locationType === 'QUARANTINE' ? 'red' : 'blue'}>
                {b.locationType.toLowerCase()}
              </Badge>
            </span>
          )}
          <div className="font-mono text-xs text-slate-500">
            {b.warehouseCode} / {b.locationPath}
          </div>
        </div>
      ),
    },
    {
      header: 'Item',
      cell: (b) => (
        <div>
          <span className="font-mono font-medium">{b.sku}</span>
          <div className="text-xs text-slate-500">{b.itemName}</div>
        </div>
      ),
    },
    { header: 'On hand', className: 'text-right tabular-nums', cell: (b) => b.onHand },
    {
      header: 'Allocated',
      className: 'text-right tabular-nums text-slate-500',
      cell: (b) => b.allocated,
    },
    {
      header: 'Available',
      className: 'text-right tabular-nums font-semibold',
      cell: (b) => b.available,
    },
    {
      header: 'Actions',
      className: 'w-px whitespace-nowrap text-right',
      cell: (b) => {
        const location = { id: b.locationId, code: b.locationCode, detail: b.warehouseCode };
        const item = { id: b.itemId, code: b.sku, detail: b.itemName };
        return (
          <div className="flex justify-end gap-1">
            <Link
              to={historyLink({
                locationId: b.locationId,
                locationCode: b.locationCode,
                itemId: b.itemId,
                sku: b.sku,
              })}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-blue-700 hover:bg-blue-50"
            >
              <History className="size-4" /> History
            </Link>
            {canMove && b.onHand > 0 && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setAction({ kind: 'move', location, item })}
              >
                <ArrowRightLeft /> Move
              </Button>
            )}
            {canAdjust && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setAction({ kind: 'adjust', location, item })}
              >
                <SlidersHorizontal /> Adjust
              </Button>
            )}
            {canCount && (b.locationType === 'STORAGE' || b.locationType === 'QUARANTINE') && (
              // Suspicious number? Have the bin counted blind instead of adjusting by hand.
              <Link
                to={`/counts?newBin=${b.locationId}&newBinCode=${encodeURIComponent(b.locationCode)}`}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-blue-700 hover:bg-blue-50"
              >
                <ClipboardCheck className="size-4" /> Count
              </Link>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <section>
      <PageHeader
        title="Stock"
        description="What is in each bin right now. Available = on hand − allocated to orders."
        actions={
          <>
            {canMove && (
              <Button variant="secondary" onClick={() => setAction({ kind: 'move' })}>
                <ArrowRightLeft /> Move stock
              </Button>
            )}
            {canAdjust && (
              <Button onClick={() => setAction({ kind: 'adjust' })}>
                <Plus /> Adjust stock
              </Button>
            )}
          </>
        }
      />

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <label className="relative block min-w-60 flex-1">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setParam({ q: e.target.value.trim() || null });
            }}
            placeholder="Search SKU, item name or bin…"
            className="block w-full rounded-lg border-0 bg-white py-2 pr-3 pl-9 text-sm shadow-sm ring-1 ring-slate-300 ring-inset focus:ring-2 focus:ring-blue-600 focus:outline-none"
          />
        </label>
        <select
          aria-label="Warehouse"
          value={warehouseId}
          onChange={(e) => setParam({ warehouseId: e.target.value || null })}
          className="rounded-lg border-0 bg-white py-2 pr-8 pl-3 text-sm shadow-sm ring-1 ring-slate-300 ring-inset"
        >
          <option value="">All warehouses</option>
          {warehouses.data?.data.map((w) => (
            <option key={w.id} value={w.id}>
              {w.code}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={showEmpty}
            onChange={(e) => setParam({ showEmpty: e.target.checked ? 'true' : null })}
            className="size-4 rounded border-slate-300"
          />
          Show empty bins
        </label>
      </div>

      {(locationId || itemId) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {locationId && (
            <FilterChip
              label="Location"
              value={params.get('locationCode') ?? 'selected'}
              onClear={() => setParam({ locationId: null, locationCode: null })}
            />
          )}
          {itemId && (
            <FilterChip
              label="Item"
              value={params.get('sku') ?? 'selected'}
              onClear={() => setParam({ itemId: null, sku: null })}
            />
          )}
        </div>
      )}

      {query.error && (
        <ErrorPanel
          className="mt-4"
          error={query.error}
          what="the stock list"
          onRetry={() => void query.refetch()}
          isRetrying={query.isFetching}
        />
      )}

      <div className="mt-4">
        <DataTable
          caption="Stock on hand"
          columns={columns}
          rows={query.data?.data}
          rowKey={(b) => b.id}
          isLoading={query.isFetching}
          empty={
            q || locationId || itemId
              ? 'No stock matches these filters.'
              : 'No stock yet. Adjust stock in, or receive a delivery (Phase 5).'
          }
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

      <StockActionDialog action={action} onClose={() => setAction(null)} />
    </section>
  );
}
