import { createContext, useContext } from 'react';
import { Permission } from '@wms/shared';

/** Tasks hold put-aways (inbound), picks (outbound) and counts: any of these reads opens them. */
export const TASK_READ = [
  Permission.INBOUND_READ,
  Permission.OUTBOUND_READ,
  Permission.COUNTS_READ,
] as const;

/** Anyone who may WORK some task type (the API's `/tasks/next` guard): the operator view. */
export const TASK_WORK = [
  Permission.INBOUND_RECEIVE,
  Permission.OUTBOUND_FULFIL,
  Permission.COUNTS_PERFORM,
] as const;

/**
 * Where the task screens live. The same put-away / pick / count screens run in two shells:
 * the desktop app (/tasks/:id) and the operator view (/ops/tasks/:id, Phase 8). The shell
 * provides its routes through this context, so a screen's "Next task" and "back" links stay
 * inside the shell the operator is using, and the screens exist only once.
 */
export interface TaskRoutes {
  /** True inside the operator view: hide desktop-only links (orders, ASNs, counts pages). */
  ops: boolean;
  taskPath: (id: string) => string;
  listPath: string;
  listLabel: string;
}

export const DESKTOP_TASK_ROUTES: TaskRoutes = {
  ops: false,
  taskPath: (id) => `/tasks/${id}`,
  listPath: '/tasks',
  listLabel: 'All tasks',
};

export const OPS_TASK_ROUTES: TaskRoutes = {
  ops: true,
  taskPath: (id) => `/ops/tasks/${id}`,
  listPath: '/ops',
  listLabel: 'Operator home',
};

export const TaskRoutesContext = createContext<TaskRoutes>(DESKTOP_TASK_ROUTES);

export function useTaskRoutes(): TaskRoutes {
  return useContext(TaskRoutesContext);
}
