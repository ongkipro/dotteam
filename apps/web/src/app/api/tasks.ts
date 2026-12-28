import {
  canonicalTaskStatuses,
  pageQueryString,
  projectDependencyListResponseSchema,
  projectPeopleResponseSchema,
  taskActivityResponseSchema,
  taskCommandResponseSchema,
  taskDetailResponseSchema,
  taskListQueryString,
  taskItemCommandResponseSchema,
  taskListResponseSchema,
  type AcceptTaskEvidenceInput,
  type AddTaskEvidenceInput,
  type AssignTaskInput,
  type CreateChecklistItemInput,
  type CreateTaskDependencyInput,
  type DeleteChecklistItemInput,
  type DeleteTaskDependencyInput,
  type TaskCommandResponse,
  type TaskItemCommandResponse,
  type TaskListFilters,
  type TransitionTaskInput,
  type UpdateChecklistItemInput,
  type UpdateTaskInput,
  type WithdrawTaskEvidenceInput,
} from "@dotteam/shared/contracts/tasks";
import { taskSourceResponseSchema, type CreateTaskFromMessageInput, type TaskSourceResponse } from "@dotteam/shared/contracts/conversations";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";
import { conversationQueryKeys, isDenial } from "./conversations";
import { projectPlanQueryKeys } from "./milestones";
import { projectQueryKeys } from "./projects";

// Typed TanStack Query hooks over the task API (TASK-060, `api.tasks`): the
// project task list, task detail, task activity, project people, and the
// create, edit and assignment commands; TASK-063 adds transitions, evidence
// and checklist commands (`TRANSITION_REJECTED` carries a `reason` from
// `TASK_FLOW_REJECTION_REASONS`); TASK-083 adds the project dependency list
// and the leader dependency create and delete (`TRANSITION_REJECTED`
// `DEPENDENCY_INCOMPLETE` on `Start`). Every call goes through `apiRequest`,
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
  source: (taskId: string) => [...TASKS_KEY, "source", taskId] as const,
  activity: (taskId: string) => [...TASKS_KEY, "activity", taskId] as const,
  people: (projectId: string) => [...TASKS_KEY, "people", projectId] as const,
  dependencies: (projectId: string) => [...TASKS_KEY, "dependencies", projectId] as const,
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

/**
 * The message a task was made from, as a link without its text; `null` alike
 * for none and for one out of the reader's reach. Asked only while the feature
 * is on, and held only while the task shows, because it names a room. A
 * `403` or `404` replaces what was held with `null` and ends the refresh (`HM-R5`).
 */
export function useTaskSource(taskId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: taskQueryKeys.source(taskId),
    queryFn: async ({ signal }): Promise<{ source: TaskSourceResponse["source"]; denied: boolean }> => {
      try {
        const { source } = await apiRequest(`${taskPath(taskId)}/source`, { schema: taskSourceResponseSchema, signal });
        return { source, denied: false };
      } catch (error) {
        if (!isDenial(error)) throw error;
        void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.capabilities() });
        return { source: null, denied: true };
      }
    },
    enabled: ({ state }) => enabled && !state.data?.denied,
    select: ({ source }) => source,
    gcTime: 0,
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

/** Paged dependencies of one project, oldest link first. */
export function useProjectDependencies(projectId: string) {
  return useInfiniteQuery({
    queryKey: taskQueryKeys.dependencies(projectId),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${projectPath(projectId)}/dependencies${pageQueryString({ cursor: pageParam })}`, {
        schema: projectDependencyListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/**
 * Stores the committed task and refreshes its lists, activity and the
 * project's dependencies; a reopen or a dependency change also moves other
 * tasks, so every other task detail is refetched too.
 */
function useTaskCommandSuccess() {
  const queryClient = useQueryClient();
  return async (response: Pick<TaskCommandResponse, "task">) => {
    queryClient.setQueryData(taskQueryKeys.detail(response.task.id), { ok: true, task: response.task });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: taskQueryKeys.projectLists(response.task.projectId) }),
      // Every task's feed: a dependency or reopen also writes the linked tasks' activity.
      queryClient.invalidateQueries({ queryKey: [...TASKS_KEY, "activity"] }),
      queryClient.invalidateQueries({ queryKey: taskQueryKeys.dependencies(response.task.projectId) }),
      queryClient.invalidateQueries({ queryKey: projectPlanQueryKeys.all(response.task.projectId) }),
      // Project progress and health move when a reopen resets a milestone.
      queryClient.invalidateQueries({ queryKey: projectQueryKeys.all }),
      queryClient.invalidateQueries({
        queryKey: [...TASKS_KEY, "detail"],
        predicate: (query) => query.queryKey[2] !== response.task.id,
      }),
    ]);
  };
}

export interface CreateTaskVariables {
  projectId: string;
  /** With both source fields when the task is made from a message. */
  input: CreateTaskFromMessageInput;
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

/** Path of a task sub-resource, each id encoded. */
function taskSubPath(taskId: string, ...segments: string[]): string {
  return [taskPath(taskId), ...segments.map((segment) => encodeURIComponent(segment))].join("/");
}

export interface TransitionTaskVariables {
  taskId: string;
  input: TransitionTaskInput;
  idempotencyKey: string;
}

/** Moves a task to another status; a failed gate is `TRANSITION_REJECTED` with its `reason`. */
export function useTransitionTask() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskCommandResponse, ApiError, TransitionTaskVariables>({
    mutationFn: ({ taskId, input, idempotencyKey }) =>
      apiRequest(taskSubPath(taskId, "transitions"), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskCommandResponseSchema,
      }),
    onSuccess,
  });
}

interface TaskItemCommandVariables<Input> {
  taskId: string;
  input: Input;
  /** One key per open form, reused on every retry of that form. */
  idempotencyKey: string;
}

export type AddTaskEvidenceVariables = TaskItemCommandVariables<AddTaskEvidenceInput>;

/** Adds an external URL or an own file revision as evidence. */
export function useAddTaskEvidence() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskItemCommandResponse, ApiError, AddTaskEvidenceVariables>({
    mutationFn: ({ taskId, input, idempotencyKey }) =>
      apiRequest(taskSubPath(taskId, "evidence"), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskItemCommandResponseSchema,
      }),
    onSuccess,
  });
}

export interface WithdrawTaskEvidenceVariables extends TaskItemCommandVariables<WithdrawTaskEvidenceInput> {
  evidenceId: string;
}

/** Withdraws an evidence item; the row stays in the history. */
export function useWithdrawTaskEvidence() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskItemCommandResponse, ApiError, WithdrawTaskEvidenceVariables>({
    mutationFn: ({ taskId, evidenceId, input, idempotencyKey }) =>
      apiRequest(taskSubPath(taskId, "evidence", evidenceId, "withdraw"), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskItemCommandResponseSchema,
      }),
    onSuccess,
  });
}

export interface AcceptTaskEvidenceVariables extends TaskItemCommandVariables<AcceptTaskEvidenceInput> {
  evidenceId: string;
}

/** Accepts GitHub candidate evidence, so it counts for review. */
export function useAcceptTaskEvidence() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskItemCommandResponse, ApiError, AcceptTaskEvidenceVariables>({
    mutationFn: ({ taskId, evidenceId, input, idempotencyKey }) =>
      apiRequest(taskSubPath(taskId, "evidence", evidenceId, "accept"), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskItemCommandResponseSchema,
      }),
    onSuccess,
  });
}

export type CreateChecklistItemVariables = TaskItemCommandVariables<CreateChecklistItemInput>;

/** Adds a checklist item (leaders); a required item is an acceptance criterion. */
export function useCreateChecklistItem() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskItemCommandResponse, ApiError, CreateChecklistItemVariables>({
    mutationFn: ({ taskId, input, idempotencyKey }) =>
      apiRequest(taskSubPath(taskId, "checklist"), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskItemCommandResponseSchema,
      }),
    onSuccess,
  });
}

export interface ChangeChecklistItemVariables<Input> extends TaskItemCommandVariables<Input> {
  itemId: string;
}

/** Edits a checklist item or toggles `completed`. */
export function useUpdateChecklistItem() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskItemCommandResponse, ApiError, ChangeChecklistItemVariables<UpdateChecklistItemInput>>({
    mutationFn: ({ taskId, itemId, input, idempotencyKey }) =>
      apiRequest(taskSubPath(taskId, "checklist", itemId), {
        method: "PATCH",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskItemCommandResponseSchema,
      }),
    onSuccess,
  });
}

/** Deletes a checklist item (leaders); `expectedVersion` is the TASK version. */
export function useDeleteChecklistItem() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskCommandResponse, ApiError, ChangeChecklistItemVariables<DeleteChecklistItemInput>>({
    mutationFn: ({ taskId, itemId, input, idempotencyKey }) =>
      apiRequest(taskSubPath(taskId, "checklist", itemId), {
        method: "DELETE",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskCommandResponseSchema,
      }),
    onSuccess,
  });
}

export type CreateTaskDependencyVariables = TaskItemCommandVariables<CreateTaskDependencyInput>;

/** Adds a predecessor to a task (leaders); a cycle, self link or duplicate fails with `VALIDATION_FAILED`. */
export function useCreateTaskDependency() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskItemCommandResponse, ApiError, CreateTaskDependencyVariables>({
    mutationFn: ({ taskId, input, idempotencyKey }) =>
      apiRequest(taskSubPath(taskId, "dependencies"), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskItemCommandResponseSchema,
      }),
    onSuccess,
  });
}

export interface DeleteTaskDependencyVariables extends TaskItemCommandVariables<DeleteTaskDependencyInput> {
  /** The successor task; `input.expectedVersion` is its version. */
  taskId: string;
  dependencyId: string;
}

/** Removes a dependency (leaders); `expectedVersion` is the successor's version. */
export function useDeleteTaskDependency() {
  const onSuccess = useTaskCommandSuccess();
  return useMutation<TaskCommandResponse, ApiError, DeleteTaskDependencyVariables>({
    mutationFn: ({ taskId, dependencyId, input, idempotencyKey }) =>
      apiRequest(taskSubPath(taskId, "dependencies", dependencyId), {
        method: "DELETE",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: taskCommandResponseSchema,
      }),
    onSuccess,
  });
}
