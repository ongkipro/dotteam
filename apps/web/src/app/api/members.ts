import {
  invitationListResponseSchema,
  memberDirectoryResponseSchema,
} from "@dotteam/shared/contracts/members";
import { useInfiniteQuery } from "@tanstack/react-query";
import { apiRequest } from "./client";

// Typed TanStack Query hooks over the member directory and the owner-only
// invitation list (TASK-040, `identity.directory`). Responses are validated
// against the shared contract; failures arrive as `ApiError`.

const MEMBERS_PATH = "/api/v1/members";
const INVITATIONS_PATH = "/api/v1/invitations";

const MEMBERS_KEY = ["members"] as const;

export const memberQueryKeys = {
  all: MEMBERS_KEY,
  directory: () => [...MEMBERS_KEY, "directory"] as const,
  invitations: () => [...MEMBERS_KEY, "invitations"] as const,
};

function pageQuery(cursor: string | null): string {
  return cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
}

export interface DirectoryQueryOptions {
  enabled?: boolean;
  networkMode?: "online" | "always" | "offlineFirst";
  retry?: boolean | number | ((failureCount: number, error: Error) => boolean);
}

/** Paged member directory ordered by name; the row shape depends on the caller's role. */
export function useMemberDirectory(options: DirectoryQueryOptions = {}) {
  return useInfiniteQuery({
    queryKey: memberQueryKeys.directory(),
    ...(options.enabled !== undefined ? { enabled: options.enabled } : {}),
    ...(options.networkMode !== undefined ? { networkMode: options.networkMode } : {}),
    ...(options.retry !== undefined ? { retry: options.retry } : {}),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${MEMBERS_PATH}${pageQuery(pageParam)}`, {
        schema: memberDirectoryResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** Paged invitation list, newest first; `owner` only (others get `ApiError` `FORBIDDEN`). */
export function useInvitationList() {
  return useInfiniteQuery({
    queryKey: memberQueryKeys.invitations(),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${INVITATIONS_PATH}${pageQuery(pageParam)}`, {
        schema: invitationListResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}
