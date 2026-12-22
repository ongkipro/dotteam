import type { HandoverAction } from "@dotteam/shared";
import {
  handoverCommandResponseSchema,
  handoverDetailResponseSchema,
  handoverListQueryString,
  handoverListResponseSchema,
  type CancelHandoverInput,
  type CreateHandoverInput,
  type HandoverCommandResponse,
  type HandoverListQuery,
  type HandoverTransitionInput,
  type RequestHandoverChangesInput,
  type UpdateHandoverInput,
} from "@dotteam/shared/contracts/handovers";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";

// Typed TanStack Query hooks over the handover API (TASK-082,
// `api.handovers`). Every call goes through `apiRequest`, so responses are
// validated against the shared contract and failures arrive as `ApiError`
// (`TRANSITION_REJECTED` with `reason` `HANDOVER_STATUS`, `PROJECT_CLOSED` or
// `TEAM_NOT_PARTICIPATING`; a stale `expectedVersion` is `VERSION_CONFLICT`,
// reload and retry). Buttons follow `handover.allowedActions`.

const HANDOVERS_KEY = ["handovers"] as const;

export const handoverQueryKeys = {
  all: HANDOVERS_KEY,
  lists: () => [...HANDOVERS_KEY, "list"] as const,
  projectList: (projectId: string, query: HandoverListQuery) =>
    [...HANDOVERS_KEY, "list", projectId, query.status ? { status: query.status } : {}] as const,
  detail: (handoverId: string) => [...HANDOVERS_KEY, "detail", handoverId] as const,
};

function projectHandoversPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/handovers`;
}

function handoverPath(handoverId: string): string {
  return `/api/v1/handovers/${encodeURIComponent(handoverId)}`;
}

/** Path segment of each transition. */
const TRANSITION_SEGMENTS: Readonly<Record<HandoverAction, string>> = {
  offer: "offer",
  request_changes: "request-changes",
  acknowledge: "acknowledge",
  close: "close",
  cancel: "cancel",
};

/** Paged handovers of one project (newest first); `fetchNextPage` follows `nextCursor`. */
export function useProjectHandovers(projectId: string, query: HandoverListQuery = {}) {
  return useInfiniteQuery({
    queryKey: handoverQueryKeys.projectList(projectId, query),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${projectHandoversPath(projectId)}${handoverListQueryString(query, { cursor: pageParam })}`, {
        schema: handoverListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** One handover with its linked tasks and event log; a hidden or absent one fails with `NOT_FOUND`. */
export function useHandover(handoverId: string) {
  return useQuery({
    queryKey: handoverQueryKeys.detail(handoverId),
    queryFn: ({ signal }) => apiRequest(handoverPath(handoverId), { schema: handoverDetailResponseSchema, signal }),
  });
}

interface HandoverCommandVariables {
  /** One key per open form or button press, reused on every retry of it. */
  idempotencyKey: string;
}

export interface CreateHandoverVariables extends HandoverCommandVariables {
  projectId: string;
  input: CreateHandoverInput;
}

export interface UpdateHandoverVariables extends HandoverCommandVariables {
  handoverId: string;
  input: UpdateHandoverInput;
}

export type HandoverTransitionVariables = HandoverCommandVariables & { handoverId: string } & (
    | { action: "offer" | "acknowledge" | "close"; input: HandoverTransitionInput }
    | { action: "request_changes"; input: RequestHandoverChangesInput }
    | { action: "cancel"; input: CancelHandoverInput }
  );

function useRefreshHandovers() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: handoverQueryKeys.all });
}

/** Creates a `draft` handover in a project the caller sees. */
export function useCreateHandover() {
  const refresh = useRefreshHandovers();
  return useMutation<HandoverCommandResponse, ApiError, CreateHandoverVariables>({
    mutationFn: ({ projectId, input, idempotencyKey }) =>
      apiRequest(projectHandoversPath(projectId), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: handoverCommandResponseSchema,
      }),
    onSuccess: refresh,
  });
}

/** Edits an unoffered handover (`draft` or `changes_requested`). */
export function useUpdateHandover() {
  const refresh = useRefreshHandovers();
  return useMutation<HandoverCommandResponse, ApiError, UpdateHandoverVariables>({
    mutationFn: ({ handoverId, input, idempotencyKey }) =>
      apiRequest(handoverPath(handoverId), {
        method: "PATCH",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: handoverCommandResponseSchema,
      }),
    onSuccess: refresh,
  });
}

/** Offer, request changes (reason), acknowledge, close or cancel a handover. */
export function useHandoverTransition() {
  const refresh = useRefreshHandovers();
  return useMutation<HandoverCommandResponse, ApiError, HandoverTransitionVariables>({
    mutationFn: ({ handoverId, action, input, idempotencyKey }) =>
      apiRequest(`${handoverPath(handoverId)}/${TRANSITION_SEGMENTS[action]}`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: handoverCommandResponseSchema,
      }),
    onSuccess: refresh,
  });
}
