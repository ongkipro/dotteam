import {
  canonicalTaskStatuses,
  pageQueryString,
  projectPeopleResponseSchema,
  taskActivityResponseSchema,
  taskCommandResponseSchema,
  taskDetailResponseSchema,
  taskListQueryString,
  taskListResponseSchema,
  type AssignTaskInput,
  type CreateTaskInput,
  type TaskCommandResponse,
  type TaskListFilters,
  type UpdateTaskInput,
} from "@dotteam/shared/contracts/tasks";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";

// Typed TanStack Query hooks over the task API (TASK-060, `api.tasks`): the
// project task list, task detail, task activity, project people, and the
// create, edit and assignment commands. Every call goes through `apiRequest`,
// so responses are validated against the shared contract and failures arrive
// as `ApiError`. No UI here; screens arrive in later Batch 02 tasks.

function projectPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}`;
}

function taskPath(taskId: string): string {
  return `/api/v1/tasks/${encodeURIComponent(taskId)}`;
}

/** Canonical filters: empty search text and absent values dropped, statuses ordered. */
function canonicalFilters(filters: TaskListFilters): TaskListFilters {
  const q = filters.q?.trim();
  const status = canonicalTaskStatuses(filters.status ?? []);
  return {
    ...(status.length > 0 ? { status } : {}),
    ...(filters.assigneeUserId ? { assigneeUserId: filters.assigneeUserId } : {}),
    ...(filters.priority !== undefined ? { priority: filters.priority } : {}),
    ...(q ? { q } : {}),
  };
}

const TASKS_KEY = ["tasks"] as const;

export const taskQueryKeys = {
  all: TASKS_KEY,
  lists: () => [...TASKS_KEY, "list"] as const,
  projectLists: (projectId: string) => [...TASKS_KEY, "list", projectId] as const,
  list: (projectId: string, filters: TaskListFilters) =>
    [...TASKS_KEY, "list", projectId, canonicalFilters(filters)] as const,
  detail: (taskId: string) => [...TASKS_KEY, "detail", taskId] as const,
  activity: (taskId: string) => [...TASKS_KEY, "activity", taskId] as const,
  people: (projectId: string) => [...TASKS_KEY, "people", projectId] as const,
};

/** Paged task list of one project; `fetchNextPage` follows `nextCursor`. */
export function useProjectTasks(projectId: string, filters: TaskListFilters) {
  const applied = canonicalFilters(filters);
  return useInfiniteQuery({
    queryKey: taskQueryKeys.list(projectId, applied),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${projectPath(projectId)}/tasks${taskListQueryString(applied, { cursor: pageParam })}`, {
        schema: taskListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** One task; a hidden or absent id fails with `ApiError` code `NOT_FOUND`. */
export function useTask(taskId: string) {
  return useQuery({
    queryKey: taskQueryKeys.detail(taskId),
    queryFn: ({ signal }) => apiRequest(taskPath(taskId), { schema: taskDetailResponseSchema, signal }),
    select: (response) => response.task,
  });
}

/** Paged task activity, newest first. */
export function useTaskActivity(taskId: string) {
  return useInfiniteQuery({
    queryKey: taskQueryKeys.activity(taskId),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${taskPath(taskId)}/activity${pageQueryString({ cursor: pageParam })}`, {
        schema: taskActivityResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** Paged people who can be assignee, reviewer or mention on a project's tasks. */
export function useProjectPeople(projectId: string) {
  return useInfiniteQuery({
    queryKey: taskQueryKeys.people(projectId),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${projectPath(projectId)}/people${pageQueryString({ cursor: pageParam, limit: 100 })}`, {
        schema: projectPeopleResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** Stores the committed task and refreshes its lists and activity. */
function useTaskCommandSuccess() {
  const queryClient = useQueryClient();
  return async (response: TaskCommandResponse) => {
    queryClient.setQueryData(taskQueryKeys.detail(response.task.id), { ok: true, task: response.task });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: taskQueryKeys.projectLists(response.task.projectId) }),
      queryClient.invalidateQueries({ queryKey: taskQueryKeys.activity(response.task.id) }),
    ]);
  };
}

export interface CreateTaskVariables {
  projectId: string;
  input: CreateTaskInput;
  /** One key per open form, reused on every retry of that form. */
  idempotencyKey: string;
}

/** Creates a `backlog` task in a project. */
export function useCreateTask() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskCommandResponse, ApiError, CreateTaskVariables>({
    mutationFn: ({ projectId, input, idempotencyKey }) =>
      apiRequest(`${projectPath(projectId)}/tasks`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskCommandResponseSchema,
      }),
    onSuccess,
  });
}

export interface UpdateTaskVariables {
  taskId: string;
  /** `expectedVersion` plus the changed fields. */
  input: UpdateTaskInput;
  idempotencyKey: string;
}

/** Edits task fields; a stale `expectedVersion` fails with `VERSION_CONFLICT`. */
export function useUpdateTask() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskCommandResponse, ApiError, UpdateTaskVariables>({
    mutationFn: ({ taskId, input, idempotencyKey }) =>
      apiRequest(taskPath(taskId), {
        method: "PATCH",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskCommandResponseSchema,
      }),
    onSuccess,
  });
}

export interface AssignTaskVariables {
  taskId: string;
  input: AssignTaskInput;
  idempotencyKey: string;
}

/** Assigns, reassigns or (in Backlog) unassigns a task. */
export function useAssignTask() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskCommandResponse, ApiError, AssignTaskVariables>({
    mutationFn: ({ taskId, input, idempotencyKey }) =>
      apiRequest(`${taskPath(taskId)}/assignee`, {
        method: "PUT",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskCommandResponseSchema,
      }),
    onSuccess,
  });
}
