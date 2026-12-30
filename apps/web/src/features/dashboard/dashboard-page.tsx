import {
  AlertOctagon,
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Grid3x3,
  Package,
  RefreshCw,
  Smartphone,
  Target,
  WifiOff,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  ASN_STATUS_LABELS,
  ORDER_STATUS_LABELS,
  Permission,
  TASK_TYPE_LABELS,
  type Dashboard,
} from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { Button } from '../../components/ui/button';
import { ErrorPanel } from '../../components/ui/error-panel';
import { useOnline } from '../../lib/network';
import { cn } from '../../lib/utils';
import { useAuth } from '../auth/use-auth';
import { TASK_WORK } from '../tasks/task-routes';
import { useDashboard } from './api';
import { attentionItems, formatDay, formatDuration } from './dashboard-math';
import { Figure, KpiTile, Panel, StatusRow } from './dashboard-parts';
import { MovementsChart } from './movements-chart';

const nf = new Intl.NumberFormat('en');

/** Re-render every `ms` so "updated 12 s ago" keeps counting without a refetch. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/**
 * The manager's landing page (Phase 9): "how is my warehouse doing right now?" on one screen.
 *
 * Data flow: useDashboard(warehouseId) → GET /dashboard → one snapshot of every section the
 * caller may read → tiles, lists and the chart. The warehouse lives in the URL (?warehouseId=)
 * so a link or a reload shows the same warehouse. Sections the API left out are simply not
 * drawn; the browser never decides what a role may see.
 */
export function DashboardPage() {
  const [params, setParams] = useSearchParams();
  const warehouseId = params.get('warehouseId') ?? '';
  const query = useDashboard(warehouseId);
  const online = useOnline();
  const now = useNow(1000);
  const { can } = useAuth();

  if (query.isPending) return <p className="text-sm text-slate-500">Loading the dashboard…</p>;
  if (query.isError) {
    return (
      <ErrorPanel
        error={query.error}
        what="the dashboard"
        onRetry={() => void query.refetch()}
        isRetrying={query.isFetching}
      />
    );
  }

  const d = query.data;
  const pickWarehouse = (id: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('warehouseId', id);
        return next;
      },
      { replace: true },
    );

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <p className="mt-1 text-sm text-slate-600">
            {d.warehouse && d.today ? (
              <>
                <strong>{d.warehouse.name}</strong> · {formatDay(d.today, 'long')} · times in{' '}
                {d.warehouse.timezone}
              </>
            ) : (
              'No warehouse yet'
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {d.warehouses.length > 1 && (
            <select
              aria-label="Warehouse"
              value={d.warehouse?.id ?? ''}
              onChange={(e) => pickWarehouse(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm"
            >
              {d.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} · {w.name}
                </option>
              ))}
            </select>
          )}
          <span
            className={cn(
              'flex items-center gap-1.5 text-xs',
              online ? 'text-slate-500' : 'text-amber-700',
            )}
            aria-live="polite"
          >
            {online ? null : <WifiOff className="size-3.5" aria-hidden />}
            {online
              ? `Updated ${formatDuration(query.dataUpdatedAt, now)} ago`
              : `Offline: numbers from ${formatDuration(query.dataUpdatedAt, now)} ago`}
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            aria-label="Refresh the dashboard"
          >
            <RefreshCw className={cn(query.isFetching && 'animate-spin')} aria-hidden />
            Refresh
          </Button>
        </div>
      </header>

      {!d.warehouse ? (
        <Alert tone="info">
          Nothing to measure yet: this organization has no warehouse.{' '}
          {can(Permission.MASTER_DATA_MANAGE) && (
            <Link to="/master-data/warehouses" className="font-medium underline">
              Create one in Master data
            </Link>
          )}
        </Alert>
      ) : (
        <DashboardBody d={d} />
      )}

      {TASK_WORK.some((p) => can(p)) && (
        <Link
          to="/ops"
          className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white shadow-sm p-4 text-sm hover:bg-slate-50"
        >
          <span>
            <span className="font-semibold text-slate-900">Operator view</span>
            <span className="ml-2 text-slate-600">
              The phone screen for floor work: Next task, camera scanning, big buttons.
            </span>
          </span>
          <Smartphone className="size-5 shrink-0 text-slate-500" aria-hidden />
        </Link>
      )}
    </section>
  );
}

function DashboardBody({ d }: { d: Dashboard }) {
  const wh = d.warehouse!.id;
  const attention = attentionItems(d);
  const generatedAt = new Date(d.generatedAt).getTime();

  return (
    <>
      {(d.stock || d.accuracy) && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {d.stock && (
            <>
              <KpiTile
                label="Units on hand"
                value={nf.format(d.stock.unitsOnHand)}
                detail={`${nf.format(d.stock.unitsAllocated)} reserved for orders`}
                to={`/inventory/stock?warehouseId=${wh}`}
                icon={Boxes}
                tone="blue"
              />
              <KpiTile
                label="Items in stock"
                value={nf.format(d.stock.skusInStock)}
                detail="Different SKUs with at least one unit"
                to={`/inventory/stock?warehouseId=${wh}`}
                icon={Package}
                tone="violet"
              />
              <KpiTile
                icon={Grid3x3}
                tone="amber"
                label="Storage bins used"
                value={`${d.stock.storageBinsUsed} / ${d.stock.storageBinsTotal}`}
                detail={
                  d.stock.storageBinsTotal > 0
                    ? `${Math.round((d.stock.storageBinsUsed / d.stock.storageBinsTotal) * 100)}% of storage bins hold stock`
                    : 'No storage bins set up'
                }
                to={`/inventory/stock?warehouseId=${wh}&showEmpty=true`}
              />
            </>
          )}
          {d.accuracy && (
            <KpiTile
              icon={Target}
              tone="emerald"
              label="Inventory accuracy"
              value={d.accuracy.accuracyPct === null ? '—' : `${d.accuracy.accuracyPct}%`}
              detail={
                d.accuracy.binsCounted === 0
                  ? `No counts closed in the last ${d.accuracy.windowDays} days`
                  : `${d.accuracy.binsExact} of ${d.accuracy.binsCounted} bins exact, last ${d.accuracy.windowDays} days` +
                    (d.accuracy.unitsAdjustedAbs !== null
                      ? ` · ${d.accuracy.unitsAdjustedAbs} ${d.accuracy.unitsAdjustedAbs === 1 ? 'unit' : 'units'} corrected`
                      : '')
              }
              to="/counts?status=CLOSED"
            />
          )}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Needs attention" highlight={attention.length > 0}>
          {attention.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-slate-600">
              <CheckCircle2 className="size-4 text-emerald-600" aria-hidden />
              Nothing waiting for a decision.
            </p>
          ) : (
            <ul className="space-y-1">
              {attention.map((item) => (
                <li key={item.id}>
                  <Link
                    to={item.to}
                    className="flex items-start gap-2 rounded px-2 py-1.5 hover:bg-slate-50"
                  >
                    {item.severity === 'critical' ? (
                      <AlertOctagon className="mt-0.5 size-4 shrink-0 text-red-600" aria-hidden />
                    ) : (
                      <AlertTriangle
                        className="mt-0.5 size-4 shrink-0 text-amber-600"
                        aria-hidden
                      />
                    )}
                    <span>
                      <span className="block text-sm font-medium text-slate-900">
                        <span className="sr-only">
                          {item.severity === 'critical' ? 'Urgent: ' : 'Check: '}
                        </span>
                        {item.title}
                      </span>
                      <span className="block text-xs text-slate-500">{item.detail}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {d.work && (
          <Panel title="Open work" action={{ label: 'All tasks', to: '/tasks' }}>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="pb-1 font-medium">Type</th>
                  <th className="pb-1 text-right font-medium">Waiting</th>
                  <th className="pb-1 text-right font-medium">In progress</th>
                  <th className="pb-1 text-right font-medium">Oldest waiting</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {d.work.types.map((t) => (
                  <tr key={t.type} className="border-t border-slate-100">
                    <td className="py-1.5">
                      <Link to={`/tasks?type=${t.type}`} className="text-blue-700 hover:underline">
                        {TASK_TYPE_LABELS[t.type]}
                      </Link>
                    </td>
                    <td className="py-1.5 text-right">{t.open}</td>
                    <td className="py-1.5 text-right">{t.inProgress}</td>
                    <td
                      className={cn(
                        'py-1.5 text-right',
                        t.staleOpen > 0 && 'font-medium text-amber-700',
                      )}
                    >
                      {t.oldestOpenAt
                        ? formatDuration(new Date(t.oldestOpenAt).getTime(), generatedAt)
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        )}
      </div>

      {(d.inbound || d.outbound) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {d.inbound && (
            <Panel title="Inbound" action={{ label: 'All ASNs', to: '/inbound' }}>
              <div className="grid grid-cols-2 gap-4">
                <ul aria-label="ASNs by status">
                  {d.inbound.byStatus.map((s) => (
                    <StatusRow
                      key={s.status}
                      label={ASN_STATUS_LABELS[s.status]}
                      count={s.count}
                      to={`/inbound?status=${s.status}`}
                    />
                  ))}
                </ul>
                <dl className="space-y-2">
                  <Figure
                    label="Trucks expected today"
                    value={nf.format(d.inbound.expectedToday)}
                  />
                  <Figure
                    label="Units received today"
                    value={nf.format(d.inbound.unitsReceivedToday)}
                  />
                  <Figure
                    label="Damaged units, last 7 days"
                    value={nf.format(d.inbound.damagedUnits)}
                  />
                </dl>
              </div>
            </Panel>
          )}
          {d.outbound && (
            <Panel title="Outbound" action={{ label: 'All orders', to: '/outbound' }}>
              <div className="grid grid-cols-2 gap-4">
                <ul aria-label="Orders by status">
                  {d.outbound.byStatus.map((s) => (
                    <StatusRow
                      key={s.status}
                      label={ORDER_STATUS_LABELS[s.status]}
                      count={s.count}
                      to={`/outbound?status=${s.status}`}
                    />
                  ))}
                </ul>
                <dl className="space-y-2">
                  <Figure
                    label="Orders shipped today"
                    value={nf.format(d.outbound.ordersShippedToday)}
                  />
                  <Figure
                    label="Units shipped today"
                    value={nf.format(d.outbound.unitsShippedToday)}
                  />
                  <Figure label="Due today or late" value={nf.format(d.outbound.dueOrLate)} />
                </dl>
              </div>
            </Panel>
          )}
        </div>
      )}

      {d.movements && d.today && (
        <Panel
          title={`Units moved, last ${d.movements.length} days`}
          action={{ label: 'Open the ledger', to: '/inventory/ledger' }}
        >
          <MovementsChart days={d.movements} today={d.today} />
        </Panel>
      )}
    </>
  );
}
