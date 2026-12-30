import { useSearchParams } from 'react-router';
import {
  ADJUSTMENT_REASON_LABELS,
  MOVEMENT_TYPES,
  type LedgerEntry,
  type MovementType,
} from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Badge } from '../../components/ui/badge';
import { DataTable, Pager, type Column } from '../../components/ui/data-table';
import { cn } from '../../lib/utils';
import { useLedger } from './api';
import { FilterChip } from './filter-chip';
import { useCursorStack } from './use-cursor-stack';

const TYPE_TONE: Record<MovementType, 'neutral' | 'green' | 'amber' | 'red' | 'blue'> = {
  RECEIPT: 'green',
  MOVE: 'blue',
  ADJUSTMENT: 'amber',
  PICK: 'neutral',
  SHIP: 'red',
};

const timeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'medium',
});

/**
 * The ledger: every stock change, newest first, never edited. This is the screen that answers
 * "why does A-01-02 show 6?" — follow the running balance down the page. Filters come from
 * the URL (links from the stock screen) or the type selector.
 */
export function LedgerPage() {
  const [params, setParams] = useSearchParams();
  const locationId = params.get('locationId') ?? '';
  const itemId = params.get('itemId') ?? '';
  const movementId = params.get('movementId') ?? '';
  const type = params.get('type') ?? '';

  const clear = (...keys: string[]) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const k of keys) next.delete(k);
        return next;
      },
      { replace: true },
    );

  const filters = {
    locationId: locationId || undefined,
    itemId: itemId || undefined,
    movementId: movementId || undefined,
    type: type || undefined,
  };
  const pager = useCursorStack(JSON.stringify(filters));
  const query = useLedger({ ...filters, cursor: pager.cursor, limit: 25 });

  const columns: Column<LedgerEntry>[] = [
    {
      header: 'When',
      className: 'whitespace-nowrap text-slate-600',
      cell: (e) => timeFormat.format(new Date(e.createdAt)),
    },
    { header: 'Type', cell: (e) => <Badge tone={TYPE_TONE[e.type]}>{e.type.toLowerCase()}</Badge> },
    {
      header: 'Bin',
      cell: (e) => (
        <span className="font-mono">
          {e.locationCode}
          <span className="ml-1 text-xs text-slate-500">{e.warehouseCode}</span>
        </span>
      ),
    },
    { header: 'Item', cell: (e) => <span className="font-mono">{e.sku}</span> },
    {
      header: 'Change',
      className: 'text-right tabular-nums font-semibold',
      cell: (e) => (
        <span className={cn(e.qtyDelta > 0 ? 'text-emerald-700' : 'text-red-700')}>
          {e.qtyDelta > 0 ? `+${e.qtyDelta}` : e.qtyDelta}
        </span>
      ),
    },
    {
      header: 'Balance',
      className: 'text-right tabular-nums',
      cell: (e) => e.balanceAfter,
    },
    {
      header: 'Why',
      cell: (e) => (
        <div className="text-sm">
          {e.reason && <span>{ADJUSTMENT_REASON_LABELS[e.reason]}</span>}
          {e.reference && (
            <span className="ml-1 font-mono text-xs text-slate-500">{e.reference}</span>
          )}
          {e.note && <div className="text-xs text-slate-500">{e.note}</div>}
        </div>
      ),
    },
    { header: 'By', className: 'text-slate-600', cell: (e) => e.userName ?? '—' },
  ];

  return (
    <section>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Ledger</h1>
        <p className="mt-1 text-sm text-slate-600">
          Every stock movement, newest first. Entries are never changed: corrections are new
          adjustment entries.
        </p>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <select
          aria-label="Movement type"
          value={type}
          onChange={(e) =>
            setParams(
              (prev) => {
                const next = new URLSearchParams(prev);
                if (e.target.value) next.set('type', e.target.value);
                else next.delete('type');
                return next;
              },
              { replace: true },
            )
          }
          className="rounded-lg border-0 bg-white py-2 pr-8 pl-3 text-sm shadow-sm ring-1 ring-slate-300 ring-inset"
        >
          <option value="">All movement types</option>
          {MOVEMENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {t.charAt(0) + t.slice(1).toLowerCase()}
            </option>
          ))}
        </select>
        {locationId && (
          <FilterChip
            label="Bin"
            value={params.get('locationCode') ?? 'selected'}
            onClear={() => clear('locationId', 'locationCode')}
          />
        )}
        {itemId && (
          <FilterChip
            label="Item"
            value={params.get('sku') ?? 'selected'}
            onClear={() => clear('itemId', 'sku')}
          />
        )}
        {movementId && (
          <FilterChip
            label="Movement"
            value={movementId.slice(-8)}
            onClear={() => clear('movementId')}
          />
        )}
      </div>

      {query.error && (
        <ErrorPanel
          className="mt-4"
          error={query.error}
          what="the ledger"
          onRetry={() => void query.refetch()}
          isRetrying={query.isFetching}
        />
      )}

      <div className="mt-4">
        <DataTable
          caption="Inventory ledger"
          columns={columns}
          rows={query.data?.data}
          rowKey={(e) => e.id}
          isLoading={query.isFetching}
          empty="No movements match these filters."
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
