import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  IDEMPOTENCY_HEADER,
  NextTaskResponseSchema,
  TaskListResponseSchema,
  TaskSchema,
  TaskSummarySchema,
  type CompleteCount,
  type CompletePick,
  type CompletePutaway,
  type TaskType,
} from '@wms/shared';
import { apiFetch } from '../../lib/api-client';
import { toQueryString, type ListParams } from '../master-data/api';

/**
 * Server state for work tasks (put-aways, picks and counts).
 *   list      → GET  /tasks?mine=true | ?status=DONE | ?asnId=… | ?orderId=… | ?countId=…
 *   next      → POST /tasks/next            (my task in progress, else claim the oldest open one)
 *   claim     → POST /tasks/:id/claim       (no key: repeating it is harmless)
 *   release   → POST /tasks/:id/release
 *   complete  → POST /tasks/:id/complete    (Idempotency-Key: it moves stock / records a count)
 * Completing invalidates tasks, ASNs, orders and counts (it may close or advance one) and
 * inventory (stock moved).
 */
export const taskKeys = {
  all: ['tasks'] as const,
  list: (params: ListParams) => [...taskKeys.all, 'list', params] as const,
  detail: (id: string) => [...taskKeys.all, 'detail', id] as const,
  summary: () => [...taskKeys.all, 'summary'] as const,
};

/**
 * GET /tasks/summary — the operator home (Phase 8). Under `taskKeys.all`, so finishing or
 * taking a task refreshes it; it also re-polls every 15 s while the home screen is open, so new
 * work released by a manager shows up without pulling to refresh.
 */
export function useTaskSummary() {
  return useQuery({
    queryKey: taskKeys.summary(),
    queryFn: ({ signal }) => apiFetch('/tasks/summary', { schema: TaskSummarySchema, signal }),
    refetchInterval: 15_000,
  });
}

export function useTasks(params: ListParams) {
  return useQuery({
    queryKey: taskKeys.list(params),
    queryFn: ({ signal }) =>
      apiFetch(`/tasks${toQueryString(params)}`, { schema: TaskListResponseSchema, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useTask(id: string) {
  return useQuery({
    queryKey: taskKeys.detail(id),
    queryFn: ({ signal }) => apiFetch(`/tasks/${id}`, { schema: TaskSchema, signal }),
  });
}

async function invalidateAfterWork(queryClient: ReturnType<typeof useQueryClient>) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: taskKeys.all }),
    queryClient.invalidateQueries({ queryKey: ['asns'] }),
    queryClient.invalidateQueries({ queryKey: ['orders'] }),
    queryClient.invalidateQueries({ queryKey: ['counts'] }),
    queryClient.invalidateQueries({ queryKey: ['inventory'] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
  ]);
}

/**
 * "Give me work": the API returns the task I'm already doing, or claims the oldest open one
 * for me (FOR UPDATE SKIP LOCKED, so two pickers never get the same task). `task: null`
 * means the queue is empty. No key: asking twice just returns the same task.
 */
export function useNextTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (type?: TaskType) =>
      apiFetch('/tasks/next', {
        method: 'POST',
        body: type ? { type } : {},
        schema: NextTaskResponseSchema,
      }),
    onSuccess: async ({ task }) => {
      if (task) queryClient.setQueryData(taskKeys.detail(task.id), task);
      await queryClient.invalidateQueries({ queryKey: taskKeys.all });
    },
  });
}

type TaskCommand =
  | { kind: 'claim' | 'release' }
  | { kind: 'complete'; body: CompletePutaway | CompletePick | CompleteCount; key: string };

export function useTaskCommand(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (command: TaskCommand) =>
      apiFetch(`/tasks/${id}/${command.kind}`, {
        method: 'POST',
        body: command.kind === 'complete' ? command.body : {},
        ...(command.kind === 'complete' ? { headers: { [IDEMPOTENCY_HEADER]: command.key } } : {}),
        schema: TaskSchema,
      }),
    onSuccess: (task) => queryClient.setQueryData(taskKeys.detail(task.id), task),
    onSettled: () => invalidateAfterWork(queryClient),
  });
}
