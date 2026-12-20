import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { ApiError } from "../../api/client";
import { safeNextPath, signInHref } from "./next-path";
import { isSessionMeQueryKey } from "./session-query";

// Query-client side of the `/app` session boundary: a `401` from any later
// query or mutation ends the private view the same way the `/app`
// `beforeLoad` does. It is a full document navigation, so no in-memory
// private state survives it.

let leavingPrivateView = false;

function currentPrivatePath(): string | null {
  return safeNextPath(`${window.location.pathname}${window.location.search}`);
}

/**
 * Handles an API failure of a query or mutation. `401` (signed out or session
 * revoked) clears the cache and replaces the page with `/sign-in?next=<path>`;
 * a `403` on `/api/v1/me` (membership no longer active) clears the cache and
 * reloads, so the `/app` boundary renders the access-removed screen. Every
 * other error stays with the component that asked for the data.
 */
export function handleSessionBoundaryError(
  queryClient: QueryClient,
  error: unknown,
  queryKey: QueryKey | undefined,
): void {
  if (!(error instanceof ApiError) || leavingPrivateView) {
    return;
  }
  const isUnauthenticated = error.status === 401;
  const isAccessRemoved =
    error.status === 403 && queryKey !== undefined && isSessionMeQueryKey(queryKey);
  if (!isUnauthenticated && !isAccessRemoved) {
    return;
  }
  queryClient.clear();
  const privatePath = currentPrivatePath();
  if (privatePath === null) {
    // Outside `/app` nothing private is on screen; the cleared cache is enough.
    return;
  }
  leavingPrivateView = true;
  if (isUnauthenticated) {
    window.location.replace(signInHref(privatePath));
  } else {
    window.location.reload();
  }
}
