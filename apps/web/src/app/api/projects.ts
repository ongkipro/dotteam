import {
  createProjectResponseSchema,
  projectDetailResponseSchema,
  projectListQueryString,
  projectListResponseSchema,
  projectSummaryResponseSchema,
  type CreateProjectInput,
  type CreateProjectResponse,
  type ProjectDirectorySearch,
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
  };
}

const PROJECTS_KEY = ["projects"] as const;

export const projectQueryKeys = {
  all: PROJECTS_KEY,
  lists: () => [...PROJECTS_KEY, "list"] as const,
  list: (filters: ProjectDirectorySearch) =>
    [...PROJECTS_KEY, "list", canonicalFilters(filters)] as const,
  detail: (projectId: string) => [...PROJECTS_KEY, "detail", projectId] as const,
  summary: () => [...PROJECTS_KEY, "summary"] as const,
};

/** Paged project list for UI-02 filters; `fetchNextPage` follows `nextCursor`. */
export function useProjectList(filters: ProjectDirectorySearch) {
  const applied = canonicalFilters(filters);
  return useInfiniteQuery({
    queryKey: projectQueryKeys.list(applied),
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

/** Lifecycle and needs-owner counts over the caller's visible projects. */
export function useProjectSummary() {
  return useQuery({
    queryKey: projectQueryKeys.summary(),
    queryFn: ({ signal }) =>
      apiRequest(`${PROJECTS_PATH}/summary`, { schema: projectSummaryResponseSchema, signal }),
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
