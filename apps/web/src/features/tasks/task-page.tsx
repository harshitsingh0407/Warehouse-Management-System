import { useParams } from 'react-router';
import { ErrorPanel } from '../../components/ui/error-panel';
import { CountTaskScreen } from '../counts/count-task-screen';
import { useTask } from './api';
import { PickScreen } from './pick-screen';
import { PutawayScreen } from './putaway-screen';

/** /tasks/:id in the desktop app. */
export function TaskPage() {
  const { id = '' } = useParams();
  return <TaskView id={id} />;
}

/**
 * One task, by type: PICK → PickScreen, COUNT → CountTaskScreen (features/counts), else the
 * putaway screen. Used by the desktop route and by the operator view (/ops/tasks/:id), which
 * wraps it in its own TaskRoutes context so links and "Next task" stay in /ops.
 * `key={task.id}` gives every task fresh screen state (and its own draft).
 */
export function TaskView({ id }: { id: string }) {
  const query = useTask(id);
  if (query.error)
    return (
      <ErrorPanel
        error={query.error}
        what="this task"
        onRetry={() => void query.refetch()}
        isRetrying={query.isFetching}
      />
    );
  if (!query.data) return <p className="text-sm text-slate-500">Loading…</p>;
  switch (query.data.type) {
    case 'PICK':
      return <PickScreen key={query.data.id} task={query.data} />;
    case 'COUNT':
      return <CountTaskScreen key={query.data.id} task={query.data} />;
    default:
      return <PutawayScreen key={query.data.id} task={query.data} />;
  }
}
