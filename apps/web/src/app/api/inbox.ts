import {
  inboxListResponseSchema,
  inboxMarkAllReadResponseSchema,
  inboxMarkReadResponseSchema,
  inboxUnreadCountResponseSchema,
  myWorkResponseSchema,
  type InboxMarkAllReadResponse,
  type InboxMarkReadResponse,
  type InboxFilter,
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
  list: (tab: InboxTab, filter?: InboxFilter) => [...INBOX_KEY, "list", tab, filter ?? null] as const,
  unreadCount: () => [...INBOX_KEY, "unread-count"] as const,
};

export const myWorkQueryKeys = {
  all: ["my-work"] as const,
};

function inboxListPath(tab: InboxTab, filter: InboxFilter | undefined, cursor: string | null): string {
  const query = new URLSearchParams({ tab, ...(filter !== undefined && { filter }) });
  if (cursor !== null) {
    query.set("cursor", cursor);
  }
  return `/api/v1/inbox?${query.toString()}`;
}

/** Paged inbox items of one tab, or of one filter in it, newest first; `fetchNextPage` follows `nextCursor`. */
export function useInbox(tab: InboxTab, filter?: InboxFilter, enabled = true) {
  return useInfiniteQuery({
    queryKey: inboxQueryKeys.list(tab, filter),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(inboxListPath(tab, filter, pageParam), { schema: inboxListResponseSchema, signal }),
    enabled,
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

/** The same count for each tab, from the same request. */
export function useInboxUnreadByTab() {
  return useQuery({
    queryKey: inboxQueryKeys.unreadCount(),
    queryFn: ({ signal }) =>
      apiRequest("/api/v1/inbox/unread-count", { schema: inboxUnreadCountResponseSchema, signal }),
    select: (response) => response.byTab,
  });
}

/**
 * Marks one item read (idempotent); a hidden, foreign or absent id fails with
 * `NOT_FOUND`. With `waits` it is sent once the network is back, for an item
 * that was opened: nobody is there any more to press again.
 */
export function useMarkInboxItemRead({ waits = false }: { waits?: boolean } = {}) {
  const queryClient = useQueryClient();
  return useMutation<InboxMarkReadResponse, ApiError, { notificationId: string }>({
    ...(waits && { networkMode: "online" }),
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
