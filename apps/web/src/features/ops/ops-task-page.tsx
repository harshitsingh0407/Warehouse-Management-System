import { useParams } from 'react-router';
import { useTask } from '../tasks/api';
import { TaskView } from '../tasks/task-page';
import { useWakeLock } from './use-wake-lock';

/**
 * /ops/tasks/:id — the same task screens as the desktop app, inside the operator shell
 * (OpsLayout provides the routes and scan settings). The screen stays on while the task is
 * still to do. (useTask shares its cache entry with TaskView: no second request.)
 */
export function OpsTaskPage() {
  const { id = '' } = useParams();
  const task = useTask(id);
  const active = task.data?.status === 'OPEN' || task.data?.status === 'IN_PROGRESS';
  useWakeLock(active);
  return <TaskView id={id} />;
}
