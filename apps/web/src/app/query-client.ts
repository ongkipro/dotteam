import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api/client";
import { handleSessionBoundaryError } from "./features/session/session-boundary";

const MAX_QUERY_RETRIES = 3;

/**
 * A `4xx` answer is a decision, not a transient failure: retrying it only
 * delays the session boundary (`401`) or the refusal the user must see.
 */
function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return false;
  }
  return failureCount < MAX_QUERY_RETRIES;
}

/**
 * The single TanStack Query client, shared by the router context and React
 * tree. Any query or mutation that fails with `401` goes to the `/app`
 * session boundary (`ui.session`).
 */
export const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => handleSessionBoundaryError(queryClient, error, query.queryKey),
  }),
  mutationCache: new MutationCache({
    onError: (error) => handleSessionBoundaryError(queryClient, error, undefined),
  }),
  defaultOptions: {
    queries: { retry: shouldRetryQuery },
    // A command without a network fails at once and says so. The library would
    // hold it back, with its form busy, and send it later by itself, also after
    // the person closed the form.
    mutations: { networkMode: "always" },
  },
});
