import { normalizeName } from "@dotteam/shared/contracts/common";
import { messageSearchResponseSchema, type MessageSearchItem } from "@dotteam/shared/contracts/conversations";
import { searchQueryString, searchResponseSchema, type SearchRequest } from "@dotteam/shared/contracts/search";
import { useInfiniteQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { ApiError, apiRequest } from "./client";
import { conversationQueryKeys } from "./conversations";

// Typed TanStack Query hook over the global search API (TASK-084,
// `api.search`). Every call goes through `apiRequest`, so responses are
// validated against the shared contract and failures arrive as `ApiError`.
// Each page carries the scoped per-kind `counts` for the tabs; a cursor from
// another query, actor or team set fails with `VALIDATION_FAILED` (`cursor`),
// so a changed search starts again from the first page. Message search
// (TASK-192) is a request of its own under a key of its own.

const SEARCH_PATH = "/api/v1/search";

const SEARCH_KEY = ["search"] as const;

export const searchQueryKeys = {
  all: SEARCH_KEY,
  results: (request: SearchRequest) =>
    [
      ...SEARCH_KEY,
      {
        q: request.q,
        type: request.type ?? "all",
        projectId: request.projectId ?? null,
        teamId: request.teamId ?? null,
        includeClosed: request.includeClosed ?? false,
      },
    ] as const,
  messages: (q: string) => [...SEARCH_KEY, "messages", q] as const,
};

/**
 * Paged search results, newest change first; `fetchNextPage` follows
 * `nextCursor`. Pass `enabled: false` until the query has at least two
 * characters after trimming.
 */
export function useSearch(request: SearchRequest, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: searchQueryKeys.results(request),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(`${SEARCH_PATH}${searchQueryString(request, { cursor: pageParam })}`, {
        schema: searchResponseSchema,
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: options.enabled ?? true,
  });
}

/** One page of message hits; `denied` after a refusal, for example when the feature was turned off meanwhile. */
export interface MessageSearchPage {
  items: readonly MessageSearchItem[];
  count: number;
  nextCursor: string | null;
  denied: boolean;
}

/** Replaces every held page with one that says so, whichever page was refused. */
function denyMessageSearch(queryClient: QueryClient, query: string): void {
  const queryKey = searchQueryKeys.messages(query);
  // The refused read would keep the other pages.
  void queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData<InfiniteData<MessageSearchPage>>(queryKey, {
    pages: [{ items: [], count: 0, nextCursor: null, denied: true }],
    pageParams: [null],
  });
}

/**
 * Messages that contain `q` in the rooms the person belongs to now, newest
 * first. The most expensive read of the API, so there is never more than one
 * request under way: a changed query aborts the one before it, and a failure
 * is repeated only by the person. A `403` or `404` for any page clears them
 * all and ends the refresh (`HM-R5`). No hit is held once the screen is closed or
 * the query changed, so none is shown again before the server confirmed it.
 */
export function useMessageSearch(q: string, options: { enabled: boolean }) {
  const queryClient = useQueryClient();
  // As the server compares it, so another spelling of the same query asks nothing new.
  const query = normalizeName(q);
  return useInfiniteQuery({
    queryKey: searchQueryKeys.messages(query),
    // Reading `signal` is what makes a changed query abort this request.
    queryFn: async ({ pageParam, signal }): Promise<MessageSearchPage> => {
      const params = new URLSearchParams({ type: "message", q: query });
      if (pageParam !== null) params.set("cursor", pageParam);
      try {
        const { items, count, nextCursor } = await apiRequest(`${SEARCH_PATH}?${params.toString()}`, {
          schema: messageSearchResponseSchema,
          signal,
        });
        return { items, count, nextCursor, denied: false };
      } catch (error) {
        // An aborted search is nobody's any more: nothing is held for it.
        if (!signal.aborted && error instanceof ApiError && (error.status === 403 || error.status === 404)) {
          denyMessageSearch(queryClient, query);
          void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.capabilities() });
        }
        throw error;
      }
    },
    initialPageParam: null as string | null,
    getNextPageParam: ({ nextCursor }) => nextCursor,
    enabled: ({ state }) => options.enabled && !state.data?.pages.some(({ denied }) => denied),
    retry: false,
    gcTime: 0,
  });
}
