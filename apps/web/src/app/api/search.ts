import { searchQueryString, searchResponseSchema, type SearchRequest } from "@dotteam/shared/contracts/search";
import { useInfiniteQuery } from "@tanstack/react-query";
import { apiRequest } from "./client";

// Typed TanStack Query hook over the global search API (TASK-084,
// `api.search`). Every call goes through `apiRequest`, so responses are
// validated against the shared contract and failures arrive as `ApiError`.
// Each page carries the scoped per-kind `counts` for the tabs; a cursor from
// another query, actor or team set fails with `VALIDATION_FAILED` (`cursor`),
// so a changed search starts again from the first page.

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
