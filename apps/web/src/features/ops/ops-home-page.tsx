import { ArrowRight, Boxes, ClipboardCheck, PackageCheck, PlayCircle } from 'lucide-react';
import { useState, type ComponentType, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { TASK_TYPE_LABELS, type Task, type TaskType } from '@wms/shared';
import { ErrorPanel } from '../../components/ui/error-panel';
import { cn } from '../../lib/utils';
import { useAuth } from '../auth/use-auth';
import { useTaskSummary } from '../tasks/api';
import { OPS_TASK_ROUTES } from '../tasks/task-routes';
import { useGoToNextTask } from '../tasks/use-go-to-next-task';

const TYPE_ICONS: Record<TaskType, ComponentType<{ className?: string }>> = {
  PUTAWAY: Boxes,
  PICK: PackageCheck,
  COUNT: ClipboardCheck,
};

/** "Pick 2 × SKU-100 at A-01-02", "Count A-01-03", "Put away 9 × SKU-100 → A-01-02". */
function describe(task: Task): string {
  switch (task.type) {
    case 'PICK':
      return `Pick ${task.qty} × ${task.sku} at ${task.fromLocation.code}`;
    case 'COUNT':
      return `Count bin ${task.fromLocation.code}`;
    default:
      return `Put away ${task.qty} × ${task.sku} → ${task.suggestedLocation?.code ?? 'a storage bin'}`;
  }
}

/**
 * Operator home (/ops, Phase 8): one big button. The operator doesn't browse a list and pick
 * work; they press Next task and the queue (POST /tasks/next, FOR UPDATE SKIP LOCKED) hands
 * them the oldest task they may do. Chips narrow it to one type, e.g. "only picks today".
 * A task already in progress is offered first, so a dropped phone or a reload never loses it.
 */
export function OpsHomePage() {
  const { session } = useAuth();
  const summary = useTaskSummary();
  const next = useGoToNextTask();
  const navigate = useNavigate();
  const [type, setType] = useState<TaskType | null>(null);

  const types = summary.data?.types ?? [];
  const waiting = (t: TaskType | null) =>
    types.filter((s) => t === null || s.type === t).reduce((n, s) => n + s.open, 0);
  const myTask = summary.data?.myTask ?? null;

  return (
    <section className="space-y-4">
      <h1 className="text-xl font-semibold">Hi {session?.user.displayName.split(' ')[0]}</h1>

      {summary.error && (
        <ErrorPanel
          error={summary.error}
          what="your work"
          onRetry={() => void summary.refetch()}
          isRetrying={summary.isFetching}
        />
      )}

      {myTask && (
        <Link
          to={OPS_TASK_ROUTES.taskPath(myTask.id)}
          className="flex items-center gap-3 rounded-xl bg-amber-50 p-4 ring-2 ring-amber-300"
        >
          <PlayCircle className="size-8 shrink-0 text-amber-600" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-amber-800">Continue your task</span>
            <span className="block truncate text-lg font-semibold">{describe(myTask)}</span>
          </span>
          <ArrowRight className="size-6 text-amber-700" aria-hidden />
        </Link>
      )}

      <button
        type="button"
        onClick={() =>
          // One task at a time: with a task in progress the button continues it, whatever the
          // chip says (asking the queue for another type would claim a second task).
          myTask
            ? void navigate(OPS_TASK_ROUTES.taskPath(myTask.id))
            : void next.go(type ?? undefined)
        }
        disabled={next.isPending}
        // The screen's one main action, so it wears the accent colour (UI refresh, ADR-0031).
        // Both lines in white: white on blue-600 = 5.2:1. (A paler blue-100 second line looked
        // softer but measured 4.2:1, under WCAG AA's 4.5:1; the axe E2E test caught it.)
        className="flex w-full flex-col items-center justify-center gap-1 rounded-2xl bg-blue-600 px-4 py-8 text-white shadow-lg shadow-blue-600/20 active:bg-blue-800 disabled:bg-blue-400"
      >
        <span className="text-3xl font-bold">
          {next.isPending ? 'Finding work…' : myTask ? 'Continue' : 'Next task'}
        </span>
        <span className="text-sm text-white">
          {myTask
            ? 'You already have a task in progress'
            : summary.data
              ? `${waiting(type)} waiting${type ? ` · ${TASK_TYPE_LABELS[type].toLowerCase()} only` : ''}`
              : ' '}
        </span>
      </button>

      {types.length > 1 && (
        <div role="radiogroup" aria-label="Kind of work" className="grid grid-cols-2 gap-2">
          <Chip selected={type === null} onSelect={() => setType(null)} label="All work">
            {waiting(null)}
          </Chip>
          {types.map((s) => {
            const Icon = TYPE_ICONS[s.type];
            return (
              <Chip
                key={s.type}
                selected={type === s.type}
                onSelect={() => setType(s.type)}
                label={TASK_TYPE_LABELS[s.type]}
                icon={<Icon className="size-5" />}
              >
                {s.open}
              </Chip>
            );
          })}
        </div>
      )}

      <p className="text-center text-xs text-slate-600">
        Scan labels with the camera button in any scan field, or with a Bluetooth scanner.
      </p>
    </section>
  );
}

function Chip({
  selected,
  onSelect,
  label,
  icon,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  label: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'flex min-h-14 items-center justify-between gap-2 rounded-xl px-4 text-left shadow-sm ring-1',
        // Selected filter in dark slate, so it never competes with the blue Next task button.
        selected
          ? 'bg-slate-900 text-white ring-slate-900'
          : 'bg-white text-slate-900 ring-slate-200 active:bg-slate-50',
      )}
    >
      <span className="flex items-center gap-2 font-medium">
        {icon}
        {label}
      </span>
      <span className="text-lg font-semibold tabular-nums">{children}</span>
    </button>
  );
}
