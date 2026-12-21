import {
  inboxListResponseSchema,
  inboxMarkAllReadResponseSchema,
  inboxMarkReadResponseSchema,
  inboxUnreadCountResponseSchema,
  myWorkResponseSchema,
  type InboxMarkAllReadResponse,
  type InboxMarkReadResponse,
  type InboxTab,
} from "@dotteam/shared/contracts/inbox";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";

// Typed TanStack Query hooks over the inbox and My Work API (TASK-065,
// `api.inbox`). Every call goes through `apiRequest`, so responses are
// validated against the shared contract and failures arrive as `ApiError`.
// Polling cadence and focus refetch belong to the screens (TASK-070,
// TASK-071); no UI here.

const INBOX_KEY = ["inbox"] as const;

export const inboxQueryKeys = {
  all: INBOX_KEY,
  list: (tab: InboxTab) => [...INBOX_KEY, "list", tab] as const,
  unreadCount: () => [...INBOX_KEY, "unread-count"] as const,
};

export const myWorkQueryKeys = {
  all: ["my-work"] as const,
};

function inboxListPath(tab: InboxTab, cursor: string | null): string {
  const query = new URLSearchParams({ tab });
  if (cursor !== null) {
    query.set("cursor", cursor);
  }
  return `/api/v1/inbox?${query.toString()}`;
}

/** Paged inbox items of one tab, newest first; `fetchNextPage` follows `nextCursor`. */
export function useInbox(tab: InboxTab) {
  return useInfiniteQuery({
    queryKey: inboxQueryKeys.list(tab),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(inboxListPath(tab, pageParam), { schema: inboxListResponseSchema, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

/** Unread items of both tabs the caller can see now. */
export function useInboxUnreadCount(options: { refetchInterval?: number | false } = {}) {
  return useQuery({
    queryKey: inboxQueryKeys.unreadCount(),
    queryFn: ({ signal }) =>
      apiRequest("/api/v1/inbox/unread-count", { schema: inboxUnreadCountResponseSchema, signal }),
    select: (response) => response.unreadCount,
    refetchInterval: options.refetchInterval,
  });
}

/** Marks one item read (idempotent); a hidden, foreign or absent id fails with `NOT_FOUND`. */
export function useMarkInboxItemRead() {
  const queryClient = useQueryClient();
  return useMutation<InboxMarkReadResponse, ApiError, { notificationId: string }>({
    mutationFn: ({ notificationId }) =>
      apiRequest(`/api/v1/inbox/${encodeURIComponent(notificationId)}/read`, {
        method: "POST",
        schema: inboxMarkReadResponseSchema,
      }),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: inboxQueryKeys.all });
    },
  });
}

/** Marks every visible unread item read. */
export function useMarkAllInboxItemsRead() {
  const queryClient = useQueryClient();
  return useMutation<InboxMarkAllReadResponse, ApiError>({
    mutationFn: () =>
      apiRequest("/api/v1/inbox/read-all", { method: "POST", schema: inboxMarkAllReadResponseSchema }),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: inboxQueryKeys.all });
    },
  });
}

/** The caller's review queue and open tasks, grouped against today in WIB. */
export function useMyWork() {
  return useQuery({
    queryKey: myWorkQueryKeys.all,
    queryFn: ({ signal }) => apiRequest("/api/v1/me/work", { schema: myWorkResponseSchema, signal }),
  });
}
