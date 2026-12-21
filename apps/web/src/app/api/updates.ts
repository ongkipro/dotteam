import {
  checkinCommandResponseSchema,
  checkinListResponseSchema,
  checkinTodayResponseSchema,
  projectUpdateDetailResponseSchema,
  projectUpdateListResponseSchema,
  updateCommandResponseSchema,
  updateSuggestionsResponseSchema,
  type CheckinCommandResponse,
  type CreateUpdateInput,
  type EditUpdateInput,
  type PostUpdateInput,
  type ProjectUpdateStatus,
  type PutCheckinInput,
  type UpdateCommandResponse,
  type UpdateSuggestionsQuery,
} from "@dotteam/shared/contracts/updates";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";

// Typed TanStack Query hooks over the project update and daily check-in API
// (TASK-064, `api.updates`). Every call goes through `apiRequest`, so
// responses are validated against the shared contract and failures arrive as
// `ApiError` (a stale `expectedVersion` is `VERSION_CONFLICT`; a second post is
// `TRANSITION_REJECTED` `UPDATE_ALREADY_POSTED`; a check-in that already exists
// today is `VERSION_CONFLICT` `CHECKIN_ALREADY_SUBMITTED`). Narrative text is
// plain text: render it as text nodes, never as HTML or Markdown.

const UPDATES_KEY = ["updates"] as const;
const CHECKINS_KEY = ["checkins"] as const;

export const updateQueryKeys = {
  all: UPDATES_KEY,
  projectList: (projectId: string, status: ProjectUpdateStatus) =>
    [...UPDATES_KEY, "project", projectId, status] as const,
  feed: () => [...UPDATES_KEY, "feed"] as const,
  detail: (updateId: string) => [...UPDATES_KEY, "detail", updateId] as const,
  suggestions: (projectId: string, query: UpdateSuggestionsQuery) =>
    [...UPDATES_KEY, "suggestions", projectId, query.periodStart, query.periodEnd] as const,
};

export const checkinQueryKeys = {
  all: CHECKINS_KEY,
  today: () => [...CHECKINS_KEY, "today"] as const,
  list: (userId: string) => [...CHECKINS_KEY, "list", userId] as const,
};

function projectUpdatesPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/updates`;
}

function updatePath(updateId: string): string {
  return `/api/v1/updates/${encodeURIComponent(updateId)}`;
}

function withQuery(path: string, params: Record<string, string | null | undefined>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value) {
      query.set(name, value);
    }
  }
  const text = query.toString();
  return text === "" ? path : `${path}?${text}`;
}

/**
 * Posted updates of one project (or the caller's own drafts), newest first.
 * `enabled: false` holds the read (e.g. until the project itself has loaded).
 */
export function useProjectUpdates(
  projectId: string,
  status: ProjectUpdateStatus = "posted",
  { enabled = true }: { enabled?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: updateQueryKeys.projectList(projectId, status),
    enabled,
    queryFn: ({ pageParam, signal }) =>
      apiRequest(withQuery(projectUpdatesPath(projectId), { status, cursor: pageParam }), {
        schema: projectUpdateListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** Posted updates across every project the caller sees, newest first. */
export function useUpdateFeed() {
  return useInfiniteQuery({
    queryKey: updateQueryKeys.feed(),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(withQuery("/api/v1/updates", { cursor: pageParam }), {
        schema: projectUpdateListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** One update with its newest revisions; another author's draft is `NOT_FOUND`. */
export function useUpdate(updateId: string) {
  return useQuery({
    queryKey: updateQueryKeys.detail(updateId),
    queryFn: ({ signal }) => apiRequest(updatePath(updateId), { schema: projectUpdateDetailResponseSchema, signal }),
  });
}

/** Completed tasks and open blockers of the period, from records (never retyped). */
export function useUpdateSuggestions(projectId: string, query: UpdateSuggestionsQuery) {
  return useQuery({
    queryKey: updateQueryKeys.suggestions(projectId, query),
    queryFn: ({ signal }) =>
      apiRequest(withQuery(`${projectUpdatesPath(projectId)}/suggestions`, { ...query }), {
        schema: updateSuggestionsResponseSchema,
        signal,
      }),
  });
}

interface UpdateCommandVariables {
  /** One key per open composer, reused on every retry of that composer. */
  idempotencyKey: string;
}

export interface CreateUpdateVariables extends UpdateCommandVariables {
  projectId: string;
  input: CreateUpdateInput;
}

export interface EditUpdateVariables extends UpdateCommandVariables {
  updateId: string;
  /** Only changed fields plus `expectedVersion`; completed tasks change by add and remove lists. */
  input: EditUpdateInput;
}

export interface PostUpdateVariables extends UpdateCommandVariables {
  updateId: string;
  input: PostUpdateInput;
}

function useRefreshUpdates() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: updateQueryKeys.all });
}

/** Creates a draft update on a project the caller sees. */
export function useCreateUpdate() {
  const refresh = useRefreshUpdates();
  return useMutation<UpdateCommandResponse, ApiError, CreateUpdateVariables>({
    mutationFn: ({ projectId, input, idempotencyKey }) =>
      apiRequest(projectUpdatesPath(projectId), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: updateCommandResponseSchema,
      }),
    onSuccess: refresh,
  });
}

/** Edits the caller's draft, or amends the caller's posted update (a new revision). */
export function useEditUpdate() {
  const refresh = useRefreshUpdates();
  return useMutation<UpdateCommandResponse, ApiError, EditUpdateVariables>({
    mutationFn: ({ updateId, input, idempotencyKey }) =>
      apiRequest(updatePath(updateId), {
        method: "PATCH",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: updateCommandResponseSchema,
      }),
    onSuccess: refresh,
  });
}

/** Posts the caller's draft (revision 1). */
export function usePostUpdate() {
  const refresh = useRefreshUpdates();
  return useMutation<UpdateCommandResponse, ApiError, PostUpdateVariables>({
    mutationFn: ({ updateId, input, idempotencyKey }) =>
      apiRequest(`${updatePath(updateId)}/post`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: updateCommandResponseSchema,
      }),
    onSuccess: refresh,
  });
}

/** Today's WIB date, prompt, auto list and check-in of the caller. */
export function useTodayCheckin() {
  return useQuery({
    queryKey: checkinQueryKeys.today(),
    queryFn: ({ signal }) => apiRequest("/api/v1/checkins/today", { schema: checkinTodayResponseSchema, signal }),
  });
}

export interface PutCheckinVariables {
  /** Only a note, plus `expectedVersion` to amend; the task list is the server's auto list. */
  input: PutCheckinInput;
  /** One key per submit or amend, reused on every retry of it. */
  idempotencyKey: string;
}

/** Submits or amends today's check-in. */
export function usePutTodayCheckin() {
  const queryClient = useQueryClient();
  return useMutation<CheckinCommandResponse, ApiError, PutCheckinVariables>({
    mutationFn: ({ input, idempotencyKey }) =>
      apiRequest("/api/v1/checkins/today", {
        method: "PUT",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: checkinCommandResponseSchema,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: checkinQueryKeys.all });
    },
  });
}

/** A member's check-ins, newest first; readable by the member, `owner` or a Director/CTO sharing a team. */
export function useCheckins(userId: string) {
  return useInfiniteQuery({
    queryKey: checkinQueryKeys.list(userId),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(withQuery("/api/v1/checkins", { userId, cursor: pageParam }), {
        schema: checkinListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}
