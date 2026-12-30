import { ArrowRight, Play } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import {
  Permission,
  TASK_STATUS_LABELS,
  TASK_TYPE_LABELS,
  TASK_TYPES,
  type Task,
  type TaskStatus,
  type TaskType,
} from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { DataTable, Pager, type Column } from '../../components/ui/data-table';
import { ApiError } from '../../lib/api-client';
import { cn } from '../../lib/utils';
import { useAuth } from '../auth/use-auth';
import { FilterChip } from '../inventory/filter-chip';
import { useCursorStack } from '../inventory/use-cursor-stack';
import { useNextTask, useTasks } from './api';

const VIEWS = [
  { id: 'todo', label: 'To do', params: {} },
  { id: 'mine', label: 'My tasks', params: { mine: true } },
  { id: 'done', label: 'Done', params: { status: 'DONE' } },
] as const;

const STATUS_TONE: Record<TaskStatus, 'neutral' | 'amber' | 'green' | 'red'> = {
  OPEN: 'neutral',
  IN_PROGRESS: 'amber',
  DONE: 'green',
  CANCELLED: 'red',
};

/**
 * Tasks: the operator's work list (put-aways and picks). "To do" = OPEN + IN_PROGRESS for
 * everyone; "My tasks" = claimed by me. Each row opens the task screen, where the bin is
 * scanned. "Next task" asks the API for work (POST /tasks/next): the queue chooses, not the
 * operator, so the oldest work goes first and two people never get the same task.
 */
export function TasksPage() {
  const [params, setParams] = useSearchParams();
  const viewId = params.get('view') ?? 'todo';
  const view = VIEWS.find((v) => v.id === viewId) ?? VIEWS[0];
  const asnId = params.get('asnId') ?? '';
  const orderId = params.get('orderId') ?? '';
  const countId = params.get('countId') ?? '';
  // ?type=COUNT — from a dashboard row (Phase 9). Unknown values are ignored, not sent.
  const typeParam = params.get('type') ?? '';
  const type = (TASK_TYPES as readonly string[]).includes(typeParam)
    ? (typeParam as TaskType)
    : undefined;
  const { can } = useAuth();
  const navigate = useNavigate();
  const next = useNextTask();
  const canWork =
    can(Permission.INBOUND_RECEIVE) ||
    can(Permission.OUTBOUND_FULFIL) ||
    can(Permission.COUNTS_PERFORM);

  async function nextTask() {
    try {
      const { task } = await next.mutateAsync(undefined);
      if (task) await navigate(`/tasks/${task.id}`);
      else toast.info('Nothing waiting for you right now.');
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      toast.error(err.detail ?? err.message);
    }
  }

  const filters = {
    ...view.params,
    type,
    asnId: asnId || undefined,
    orderId: orderId || undefined,
    countId: countId || undefined,
  };
  const pager = useCursorStack(JSON.stringify(filters));
  const query = useTasks({ ...filters, cursor: pager.cursor, limit: 25 });

  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );

  const columns: Column<Task>[] = [
    {
      header: 'Task',
      cell: (t) =>
        t.type === 'COUNT' ? (
          <div>
            <span className="font-medium">Count</span> bin{' '}
            <span className="font-mono font-medium">{t.fromLocation.code}</span>
            <div className="text-xs text-slate-500">blind: find out what is there</div>
          </div>
        ) : (
          <div>
            <span className="font-medium">{TASK_TYPE_LABELS[t.type]}</span>{' '}
            <span className="tabular-nums">{t.qty}</span> ×{' '}
            <span className="font-mono font-medium">{t.sku}</span>
            <div className="text-xs text-slate-500">{t.itemName}</div>
          </div>
        ),
    },
    {
      header: 'From → to',
      cell: (t) =>
        t.type === 'COUNT' ? (
          <span className="font-mono">{t.fromLocation.code}</span>
        ) : (
          <span className="inline-flex items-center gap-1 font-mono">
            {t.fromLocation.code} <ArrowRight className="size-3.5 text-slate-400" />
            {t.toLocation?.code ?? t.suggestedLocation?.code ?? (
              <span className="text-slate-500">choose</span>
            )}
          </span>
        ),
    },
    {
      header: 'For',
      cell: (t) =>
        t.asn ? (
          <Link to={`/inbound/${t.asn.id}`} className="font-mono text-blue-700 hover:underline">
            {t.asn.code}
          </Link>
        ) : t.order ? (
          <Link to={`/outbound/${t.order.id}`} className="font-mono text-blue-700 hover:underline">
            {t.order.code}
          </Link>
        ) : t.count ? (
          <Link to={`/counts/${t.count.id}`} className="font-mono text-blue-700 hover:underline">
            {t.count.code}
          </Link>
        ) : (
          '—'
        ),
    },
    { header: 'Assigned to', cell: (t) => t.assignedTo?.name ?? '—' },
    {
      header: 'Status',
      cell: (t) => <Badge tone={STATUS_TONE[t.status]}>{TASK_STATUS_LABELS[t.status]}</Badge>,
    },
    {
      header: '',
      className: 'w-px whitespace-nowrap text-right',
      cell: (t) => (
        <Link
          to={`/tasks/${t.id}`}
          className="rounded-md px-2 py-1 text-sm font-medium text-blue-700 hover:bg-blue-50"
        >
          {t.status === 'DONE' ? 'View' : 'Open'}
        </Link>
      ),
    },
  ];

  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Tasks</h1>
          <p className="mt-1 text-sm text-slate-600">
            Put-aways appear when receiving is completed, picks when an order is released, counts
            when a manager starts a cycle count. Go to the bin and scan it.
          </p>
        </div>
        {canWork && (
          <Button onClick={() => void nextTask()} disabled={next.isPending}>
            <Play /> Next task
          </Button>
        )}
      </div>

      <nav aria-label="Task views" className="mt-6 flex gap-1 border-b border-slate-200">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-current={v.id === view.id ? 'page' : undefined}
            onClick={() => setParam('view', v.id === 'todo' ? null : v.id)}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm font-medium',
              v.id === view.id
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800',
            )}
          >
            {v.label}
          </button>
        ))}
      </nav>

      {(type || asnId || orderId || countId) && (
        <div className="mt-3 flex gap-2">
          {type && (
            <FilterChip
              label="Type"
              value={TASK_TYPE_LABELS[type]}
              onClear={() => setParam('type', null)}
            />
          )}
          {countId && (
            <FilterChip label="Count" value="selected" onClear={() => setParam('countId', null)} />
          )}
          {asnId && (
            <FilterChip label="ASN" value="selected" onClear={() => setParam('asnId', null)} />
          )}
          {orderId && (
            <FilterChip label="Order" value="selected" onClear={() => setParam('orderId', null)} />
          )}
        </div>
      )}

      {query.error && (
        <ErrorPanel
          className="mt-4"
          error={query.error}
          what="the tasks"
          onRetry={() => void query.refetch()}
          isRetrying={query.isFetching}
        />
      )}
      <div className="mt-4">
        <DataTable
          caption="Tasks"
          columns={columns}
          rows={query.data?.data}
          rowKey={(t) => t.id}
          isLoading={query.isFetching}
          empty={view.id === 'done' ? 'No finished tasks yet.' : 'Nothing to do right now.'}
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
