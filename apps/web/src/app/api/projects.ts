import {
  createProjectResponseSchema,
  healthOverrideResponseSchema,
  projectCommandResponseSchema,
  projectDetailResponseSchema,
  projectHealthResponseSchema,
  projectTeamsCommandResponseSchema,
  projectListQueryString,
  projectListResponseSchema,
  projectSummaryResponseSchema,
  type CreateProjectInput,
  type CreateProjectResponse,
  type HealthOverrideInput,
  type HealthOverrideResponse,
  type ProjectArchivedFilter,
  type ProjectCommandResponse,
  type ProjectDirectorySearch,
  type ProjectLifecycleInput,
  type ProjectTeamsCommandResponse,
  type ProjectTeamsInput,
} from "@dotteam/shared/contracts/projects";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";

// Typed TanStack Query hooks over the project API (TASK-039, `api.projects`).
// Every call goes through `apiRequest`, so responses are validated against the
// shared contract and failures arrive as `ApiError`.

const PROJECTS_PATH = "/api/v1/projects";

/** Canonical filters: empty search text and absent values dropped. */
function canonicalFilters(filters: ProjectDirectorySearch): ProjectDirectorySearch {
  const q = filters.q?.trim();
  return {
    ...(q ? { q } : {}),
    ...(filters.lifecycle ? { lifecycle: filters.lifecycle } : {}),
    ...(filters.teamId ? { teamId: filters.teamId } : {}),
    ...(filters.needsOwner !== undefined ? { needsOwner: filters.needsOwner } : {}),
    ...(filters.health ? { health: filters.health } : {}),
    ...(filters.archived ? { archived: filters.archived } : {}),
  };
}

const PROJECTS_KEY = ["projects"] as const;

export const projectQueryKeys = {
  all: PROJECTS_KEY,
  lists: () => [...PROJECTS_KEY, "list"] as const,
  list: (filters: ProjectDirectorySearch) =>
    [...PROJECTS_KEY, "list", canonicalFilters(filters)] as const,
  detail: (projectId: string) => [...PROJECTS_KEY, "detail", projectId] as const,
  /** Without `archived`: the prefix of every summary, for invalidation. */
  summary: (archived?: ProjectArchivedFilter) =>
    [...PROJECTS_KEY, "summary", ...(archived ? [{ archived }] : [])] as const,
  health: (projectId: string) => [...PROJECTS_KEY, "health", projectId] as const,
};

export interface ProjectListQueryOptions {
  enabled?: boolean;
  networkMode?: "online" | "always" | "offlineFirst";
  retry?: boolean | number | ((failureCount: number, error: Error) => boolean);
}

/** Paged project list for UI-02 filters; `fetchNextPage` follows `nextCursor`. */
export function useProjectList(filters: ProjectDirectorySearch, options: ProjectListQueryOptions = {}) {
  const applied = canonicalFilters(filters);
  return useInfiniteQuery({
    queryKey: projectQueryKeys.list(applied),
    ...(options.enabled !== undefined ? { enabled: options.enabled } : {}),
    ...(options.networkMode !== undefined ? { networkMode: options.networkMode } : {}),
    ...(options.retry !== undefined ? { retry: options.retry } : {}),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${PROJECTS_PATH}${projectListQueryString(applied, { cursor: pageParam })}`, {
        schema: projectListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** One project; a hidden or absent id fails with `ApiError` code `NOT_FOUND`. */
export function useProject(projectId: string) {
  return useQuery({
    queryKey: projectQueryKeys.detail(projectId),
    queryFn: ({ signal }) =>
      apiRequest(`${PROJECTS_PATH}/${encodeURIComponent(projectId)}`, {
        schema: projectDetailResponseSchema,
        signal,
      }),
    select: (response) => response.project,
  });
}

/** Lifecycle and needs-owner counts over the caller's visible projects; archived ones only with `include`. */
export function useProjectSummary(archived?: ProjectArchivedFilter) {
  return useQuery({
    queryKey: projectQueryKeys.summary(archived),
    queryFn: ({ signal }) =>
      apiRequest(`${PROJECTS_PATH}/summary${projectListQueryString({ archived })}`, {
        schema: projectSummaryResponseSchema,
        signal,
      }),
    select: (response) => response.summary,
  });
}

export interface CreateProjectVariables {
  input: CreateProjectInput;
  /** One key per open form, reused on every retry of that form. */
  idempotencyKey: string;
}

/** Creates a draft project; refreshes lists and the summary on success. */
export function useCreateProject() {
  const queryClient = useQueryClient();
  return useMutation<CreateProjectResponse, ApiError, CreateProjectVariables>({
    mutationFn: ({ input, idempotencyKey }) =>
      apiRequest(PROJECTS_PATH, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: createProjectResponseSchema,
      }),
    onSuccess: async (response) => {
      queryClient.setQueryData(projectQueryKeys.detail(response.project.id), {
        ok: true,
        project: response.project,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: projectQueryKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: projectQueryKeys.summary() }),
      ]);
    },
  });
}

/** Live WIB health, the computed base, override history and whether the caller may override (TASK-081). */
export function useProjectHealth(projectId: string) {
  return useQuery({
    queryKey: projectQueryKeys.health(projectId),
    queryFn: ({ signal }) =>
      apiRequest(`${PROJECTS_PATH}/${encodeURIComponent(projectId)}/health`, {
        schema: projectHealthResponseSchema,
        signal,
      }),
  });
}

/** Refreshes everything a project-plan write can change: lists, summary, detail, health and plan reads. */
async function invalidateProjectPlan(queryClient: ReturnType<typeof useQueryClient>, projectId: string) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
    queryClient.invalidateQueries({ queryKey: ["project-plan", projectId] }),
  ]);
}

export interface ProjectWriteVariables<Input> {
  projectId: string;
  input: Input;
  /** One key per open dialog, reused on every retry of that dialog. */
  idempotencyKey: string;
}

/** `POST .../lifecycle` (`Start`, `On hold`, `Resume`, `Complete`, `Cancel`). */
export function useChangeProjectLifecycle() {
  const queryClient = useQueryClient();
  return useMutation<ProjectCommandResponse, ApiError, ProjectWriteVariables<ProjectLifecycleInput>>({
    mutationFn: ({ projectId, input, idempotencyKey }) =>
      apiRequest(`${PROJECTS_PATH}/${encodeURIComponent(projectId)}/lifecycle`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: projectCommandResponseSchema,
      }),
    onSuccess: (response) => invalidateProjectPlan(queryClient, response.project.id),
  });
}

/**
 * `PUT .../teams` with the full next list of participating teams. The response
 * `project` is `null` when the caller removed their own last team (the
 * project is now hidden from them), so the refresh keys on the request id.
 */
export function useChangeProjectTeams() {
  const queryClient = useQueryClient();
  return useMutation<ProjectTeamsCommandResponse, ApiError, ProjectWriteVariables<ProjectTeamsInput>>({
    mutationFn: ({ projectId, input, idempotencyKey }) =>
      apiRequest(`${PROJECTS_PATH}/${encodeURIComponent(projectId)}/teams`, {
        method: "PUT",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: projectTeamsCommandResponseSchema,
      }),
    onSuccess: (_response, variables) => invalidateProjectPlan(queryClient, variables.projectId),
  });
}

/** `POST .../health/override`: a 7-day leader override with an audited reason. */
export function useOverrideProjectHealth() {
  const queryClient = useQueryClient();
  return useMutation<HealthOverrideResponse, ApiError, ProjectWriteVariables<HealthOverrideInput>>({
    mutationFn: ({ projectId, input, idempotencyKey }) =>
      apiRequest(`${PROJECTS_PATH}/${encodeURIComponent(projectId)}/health/override`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: healthOverrideResponseSchema,
      }),
    onSuccess: (_response, variables) => invalidateProjectPlan(queryClient, variables.projectId),
  });
}
