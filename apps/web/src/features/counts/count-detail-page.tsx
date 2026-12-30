import { AlertTriangle, ArrowLeft, CheckCircle2, EyeOff, RotateCcw, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import {
  canCountTransition,
  Permission,
  RECOUNT_MIN_UNITS,
  type Count,
  type CountBin,
  type CountLine,
} from '@wms/shared';
import { Alert } from '../../components/ui/alert';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Button } from '../../components/ui/button';
import { ApiError } from '../../lib/api-client';
import { cn } from '../../lib/utils';
import { useAuth } from '../auth/use-auth';
import { newKey } from '../inbound/api';
import { useCount, useCountCommand } from './api';
import { CountBinBadge, CountStatusBadge } from './count-status-badge';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const fmt = (iso: string | null) => (iso ? when.format(new Date(iso)) : null);

function toastError(err: unknown) {
  if (!(err instanceof ApiError)) throw err;
  toast.error(err.detail ?? err.message, { duration: 10_000 });
}

/**
 * One cycle count. What it shows depends on who looks:
 *   approver (counts:approve)  expected / counted / variance per item, a "recount suggested"
 *                              flag, and the Recount / Approve / Cancel buttons
 *   everyone else              counted quantities only (the API sends no expected numbers)
 *
 * Approve posts one ADJUSTMENT per bin with a difference. The API refuses when the bin changed
 * after counting (COUNT_STALE: recount it), when the approver counted a bin themselves
 * (SELF_APPROVAL), or when a count is below stock reserved for an order.
 */
export function CountDetailPage() {
  const { id = '' } = useParams();
  const query = useCount(id);
  if (query.error)
    return (
      <ErrorPanel
        error={query.error}
        what="this count"
        onRetry={() => void query.refetch()}
        isRetrying={query.isFetching}
      />
    );
  if (!query.data) return <p className="text-sm text-slate-500">Loading…</p>;
  return <CountDetail key={query.data.id} count={query.data} />;
}

function CountDetail({ count }: { count: Count }) {
  const { can } = useAuth();
  const canApprove = can(Permission.COUNTS_APPROVE);
  const command = useCountCommand(count.id);
  const [key, setKey] = useState(newKey);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const inReview = count.status === 'REVIEW';
  const cancellable = canCountTransition(count.status, 'CANCELLED');
  const current = (bin: CountBin) => bin.lines.filter((l) => l.attempt === bin.attempt);
  const allCurrent = count.bins.flatMap(current);
  const withVariance = allCurrent.filter((l) => (l.variance ?? 0) !== 0);
  const net = withVariance.reduce((n, l) => n + (l.variance ?? 0), 0);

  function toggle(locationId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(locationId)) next.delete(locationId);
      else next.add(locationId);
      return next;
    });
  }

  async function run(kind: 'approve' | 'recount' | 'cancel') {
    if (kind === 'approve') {
      const message =
        withVariance.length === 0
          ? `Approve ${count.countNumber}? Every bin matched; no stock changes.`
          : `Approve ${count.countNumber}? ${withVariance.length} difference(s) will be posted as adjustments (net ${net > 0 ? '+' : ''}${net} units).`;
      if (!window.confirm(message)) return;
    }
    if (
      kind === 'cancel' &&
      !window.confirm(`Cancel ${count.countNumber}? Nothing will be posted.`)
    ) {
      return;
    }
    try {
      const done = await command.mutateAsync(
        kind === 'recount'
          ? { kind, version: count.version, locationIds: [...selected], key }
          : { kind, version: count.version, key },
      );
      setKey(newKey());
      setSelected(new Set());
      if (kind === 'approve') toast.success(`${done.countNumber} approved; stock corrected`);
      else if (kind === 'recount') toast.success(`${selected.size} bin(s) sent back for a recount`);
      else toast.success(`${done.countNumber} cancelled`);
    } catch (err) {
      toastError(err);
    }
  }

  return (
    <section className="space-y-6">
      <div>
        <Link
          to="/counts"
          className="inline-flex items-center gap-1 text-sm text-blue-700 hover:underline"
        >
          <ArrowLeft className="size-4" /> All counts
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
              <span className="font-mono">{count.countNumber}</span>
              <CountStatusBadge status={count.status} />
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {count.warehouse.code} · {count.countedBins} of {count.binCount} bin(s) counted ·
              created {fmt(count.createdAt)}
              {count.createdBy && <> by {count.createdBy}</>}
              {count.closedAt && (
                <>
                  {' '}
                  · approved {fmt(count.closedAt)} by {count.approvedBy}
                </>
              )}
            </p>
            {count.notes && <p className="mt-1 text-sm text-slate-500">{count.notes}</p>}
          </div>
          {canApprove && (
            <div className="flex flex-wrap gap-2">
              {cancellable && (
                <Button
                  variant="secondary"
                  onClick={() => void run('cancel')}
                  disabled={command.isPending}
                >
                  <XCircle /> Cancel count
                </Button>
              )}
              {inReview && (
                <Button
                  variant="secondary"
                  onClick={() => void run('recount')}
                  disabled={command.isPending || selected.size === 0}
                >
                  <RotateCcw /> Recount selected ({selected.size})
                </Button>
              )}
              {inReview && (
                <Button onClick={() => void run('approve')} disabled={command.isPending}>
                  <CheckCircle2 /> Approve
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      {count.status === 'COUNTING' && (
        <Alert tone="info">
          Waiting for {count.binCount - count.countedBins} bin(s). Operators find them under{' '}
          <Link to={`/tasks?countId=${count.id}`} className="font-medium underline">
            Tasks
          </Link>{' '}
          (or “Next task”). The count moves to review when the last bin is counted.
        </Alert>
      )}
      {!count.expectedVisible && (
        <Alert tone="info">
          <span className="inline-flex items-center gap-2">
            <EyeOff className="size-4" /> Blind count: expected quantities are shown to approvers
            only.
          </span>
        </Alert>
      )}
      {inReview && canApprove && (
        <p className="text-sm text-slate-600">
          Review the differences. Tick bins that look wrong and press{' '}
          <strong>Recount selected</strong> (a new blind count; this attempt stays as history), or{' '}
          <strong>Approve</strong> to post the differences. A recount is suggested for a difference
          of {RECOUNT_MIN_UNITS}+ units, more than 10 %, or anything found where nothing was
          expected.
        </p>
      )}

      <div className="space-y-4">
        {count.bins.map((bin) => (
          <BinCard
            key={bin.location.id}
            bin={bin}
            expectedVisible={count.expectedVisible}
            selectable={inReview && canApprove && bin.status === 'COUNTED'}
            selected={selected.has(bin.location.id)}
            onToggle={() => toggle(bin.location.id)}
          />
        ))}
      </div>
    </section>
  );
}

function BinCard({
  bin,
  expectedVisible,
  selectable,
  selected,
  onToggle,
}: {
  bin: CountBin;
  expectedVisible: boolean;
  selectable: boolean;
  selected: boolean;
  onToggle: () => void;
}) {
  const current = bin.lines.filter((l) => l.attempt === bin.attempt);
  const history = bin.lines.filter((l) => l.attempt !== bin.attempt);
  const suggested = current.some((l) => l.recountSuggested);

  return (
    <div
      className={cn(
        'rounded-lg border bg-white p-4',
        selected ? 'border-blue-400 ring-1 ring-blue-300' : 'border-slate-200',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          {selectable && (
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggle}
              aria-label={`Recount ${bin.location.code}`}
              className="size-4 rounded border-slate-300"
            />
          )}
          <span className="font-mono text-lg font-semibold">{bin.location.code}</span>
          <CountBinBadge status={bin.status} />
          {bin.attempt > 1 && <span className="text-xs text-slate-500">attempt {bin.attempt}</span>}
          {suggested && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
              <AlertTriangle className="size-3.5" /> recount suggested
            </span>
          )}
        </div>
        <div className="text-xs text-slate-500">
          {bin.countedBy ? (
            <>
              counted by {bin.countedBy.name} · {fmt(bin.countedAt)}
            </>
          ) : bin.status === 'PENDING' ? (
            <Link to={`/tasks/${bin.taskId}`} className="text-blue-700 hover:underline">
              count task
            </Link>
          ) : null}
        </div>
      </div>

      {bin.status !== 'PENDING' && (
        <LineTable lines={current} expectedVisible={expectedVisible} empty="Counted empty." />
      )}
      {history.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-slate-500">Earlier attempts</summary>
          <LineTable lines={history} expectedVisible={expectedVisible} muted />
        </details>
      )}
    </div>
  );
}

function LineTable({
  lines,
  expectedVisible,
  muted = false,
  empty,
}: {
  lines: CountLine[];
  expectedVisible: boolean;
  muted?: boolean;
  empty?: string;
}) {
  if (lines.length === 0) {
    return empty ? <p className="mt-3 text-sm text-slate-500">{empty}</p> : null;
  }
  return (
    <table className={cn('mt-3 w-full text-sm', muted && 'text-slate-500')}>
      <thead>
        <tr className="border-b border-slate-200 text-left text-xs text-slate-500 uppercase">
          {muted && <th className="py-1 pr-2 font-medium">Try</th>}
          <th className="py-1 pr-2 font-medium">Item</th>
          {expectedVisible && <th className="py-1 pr-2 text-right font-medium">Expected</th>}
          <th className="py-1 pr-2 text-right font-medium">Counted</th>
          {expectedVisible && <th className="py-1 pr-2 text-right font-medium">Difference</th>}
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.id} className="border-b border-slate-100 last:border-0">
            {muted && <td className="py-1.5 pr-2 tabular-nums">{l.attempt}</td>}
            <td className="py-1.5 pr-2">
              <span className="font-mono font-medium">{l.sku}</span>{' '}
              <span className="text-xs text-slate-500">{l.itemName}</span>
            </td>
            {expectedVisible && (
              <td className="py-1.5 pr-2 text-right tabular-nums">{l.expectedQty}</td>
            )}
            <td className="py-1.5 pr-2 text-right tabular-nums">{l.countedQty}</td>
            {expectedVisible && (
              <td
                className={cn(
                  'py-1.5 pr-2 text-right font-semibold tabular-nums',
                  !muted && (l.variance ?? 0) < 0 && 'text-red-700',
                  !muted && (l.variance ?? 0) > 0 && 'text-amber-700',
                  (l.variance ?? 0) === 0 && 'font-normal text-slate-500',
                )}
              >
                {(l.variance ?? 0) > 0 ? '+' : ''}
                {l.variance}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
