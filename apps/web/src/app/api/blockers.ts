import {
  blockerCommandResponseSchema,
  blockerListQueryString,
  blockerListResponseSchema,
  type BlockerCommandResponse,
  type BlockerListQuery,
  type RaiseBlockerInput,
  type ResolveBlockerInput,
  type UpdateBlockerInput,
} from "@dotteam/shared/contracts/blockers";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";

// Typed TanStack Query hooks over the blocker API (TASK-061, `api.blockers`).
// Every call goes through `apiRequest`, so responses are validated against the
// shared contract and failures arrive as `ApiError` (`TRANSITION_REJECTED`
// with `reason` `TASK_CLOSED`, `PROJECT_CLOSED` or `BLOCKER_RESOLVED`; a
// stale `expectedVersion` is `VERSION_CONFLICT`).

const BLOCKERS_KEY = ["blockers"] as const;

export const blockerQueryKeys = {
  all: BLOCKERS_KEY,
  lists: () => [...BLOCKERS_KEY, "list"] as const,
  projectList: (projectId: string, query: BlockerListQuery) =>
    [...BLOCKERS_KEY, "list", projectId, query.status ? { status: query.status } : {}] as const,
};

function projectBlockersPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/blockers`;
}

function blockerPath(blockerId: string): string {
  return `/api/v1/blockers/${encodeURIComponent(blockerId)}`;
}

/** Paged blockers of one project (soonest follow-up first); `fetchNextPage` follows `nextCursor`. */
export function useProjectBlockers(projectId: string, query: BlockerListQuery = {}) {
  return useInfiniteQuery({
    queryKey: blockerQueryKeys.projectList(projectId, query),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${projectBlockersPath(projectId)}${blockerListQueryString(query, { cursor: pageParam })}`, {
        schema: blockerListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

interface BlockerCommandVariables {
  /** One key per open form, reused on every retry of that form. */
  idempotencyKey: string;
}

export interface RaiseBlockerVariables extends BlockerCommandVariables {
  taskId: string;
  input: RaiseBlockerInput;
}

export interface UpdateBlockerVariables extends BlockerCommandVariables {
  blockerId: string;
  /** Only the changed fields plus `expectedVersion`; `ownerUserId` reassigns and notifies. */
  input: UpdateBlockerInput;
}

export interface ResolveBlockerVariables extends BlockerCommandVariables {
  blockerId: string;
  input: ResolveBlockerInput;
}

function useRefreshBlockerLists() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: blockerQueryKeys.lists() });
}

/** Raises a blocker on a task the caller may raise on. */
export function useRaiseBlocker() {
  const refresh = useRefreshBlockerLists();
  return useMutation<BlockerCommandResponse, ApiError, RaiseBlockerVariables>({
    mutationFn: ({ taskId, input, idempotencyKey }) =>
      apiRequest(`/api/v1/tasks/${encodeURIComponent(taskId)}/blockers`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: blockerCommandResponseSchema,
      }),
    onSuccess: refresh,
  });
}

/** Edits a blocker or moves it `open` → `mitigating`. */
export function useUpdateBlocker() {
  const refresh = useRefreshBlockerLists();
  return useMutation<BlockerCommandResponse, ApiError, UpdateBlockerVariables>({
    mutationFn: ({ blockerId, input, idempotencyKey }) =>
      apiRequest(blockerPath(blockerId), {
        method: "PATCH",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: blockerCommandResponseSchema,
      }),
    onSuccess: refresh,
  });
}

/** Resolves a blocker with a reason; `resolved` is final. */
export function useResolveBlocker() {
  const refresh = useRefreshBlockerLists();
  return useMutation<BlockerCommandResponse, ApiError, ResolveBlockerVariables>({
    mutationFn: ({ blockerId, input, idempotencyKey }) =>
      apiRequest(`${blockerPath(blockerId)}/resolve`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: blockerCommandResponseSchema,
      }),
    onSuccess: refresh,
  });
}
