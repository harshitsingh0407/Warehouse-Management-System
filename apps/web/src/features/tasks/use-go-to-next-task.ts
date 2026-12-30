import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import type { TaskType } from '@wms/shared';
import { ApiError } from '../../lib/api-client';
import { useNextTask } from './api';
import { useTaskRoutes } from './task-routes';

const NOTHING_WAITING: Record<TaskType | 'ALL', string> = {
  ALL: 'Nothing waiting for you. Nice work.',
  PUTAWAY: 'No put-away tasks waiting.',
  PICK: 'No pick tasks waiting. Nice work.',
  COUNT: 'No bins waiting to be counted.',
};

/**
 * "Next task" from any screen: asks POST /tasks/next and opens the task it hands out, inside
 * the current shell (desktop /tasks/:id or operator /ops/tasks/:id).
 */
export function useGoToNextTask() {
  const next = useNextTask();
  const navigate = useNavigate();
  const routes = useTaskRoutes();

  async function go(type?: TaskType) {
    try {
      const { task } = await next.mutateAsync(type);
      if (task) await navigate(routes.taskPath(task.id));
      else toast.info(NOTHING_WAITING[type ?? 'ALL']);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      toast.error(err.detail ?? err.message);
    }
  }

  return { go, isPending: next.isPending };
}
