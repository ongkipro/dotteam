import { queryOptions, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { z } from "zod";
import { apiRequest, ApiError } from "../../api/client";
import { safeNextPath, SIGN_IN_PATH } from "./next-path";

// The `/app` session boundary (`ui.session`): `GET /api/v1/me` through the
// TASK-035 client decides whether a private route may render. The Worker
// re-reads the D1 membership on every request, so this is the UX boundary,
// never the authority.

export const ME_PATH = "/api/v1/me" as const;

/** `GET /api/v1/me` body (`worker/auth.ts` `handleMe`). */
export const meResponseSchema = z.object({
  ok: z.literal(true),
  user: z.object({ id: z.string(), email: z.string(), name: z.string() }),
  membership: z.object({
    role: z.enum(["owner", "director", "cto", "staff"]),
    status: z.literal("active"),
  }),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export const sessionQueryKeys = {
  me: ["session", "me"] as const,
};

/** How long a confirmed `/api/v1/me` answer is reused across `/app` navigations. */
const SESSION_STALE_MS = 30_000;

export function isSessionMeQueryKey(queryKey: QueryKey): boolean {
  return (
    queryKey.length === sessionQueryKeys.me.length &&
    sessionQueryKeys.me.every((part, index) => queryKey[index] === part)
  );
}

export const meQueryOptions = queryOptions({
  queryKey: sessionQueryKeys.me,
  queryFn: ({ signal }) => apiRequest(ME_PATH, { schema: meResponseSchema, signal }),
  staleTime: SESSION_STALE_MS,
  // Coming back to the tab re-checks the session, so a revoked session or a
  // removed membership reaches the boundary without a navigation.
  refetchOnWindowFocus: "always",
});

/** Thrown by the `/app` boundary for a `403` from `/api/v1/me`: access was removed. */
export class AccessRemovedError extends Error {
  constructor() {
    super("Access to this workspace has been removed.");
    this.name = "AccessRemovedError";
  }
}

function freshCachedMe(queryClient: QueryClient): MeResponse | null {
  const state = queryClient.getQueryState<MeResponse>(sessionQueryKeys.me);
  if (
    state?.status !== "success" ||
    state.data === undefined ||
    state.isInvalidated ||
    Date.now() - state.dataUpdatedAt >= SESSION_STALE_MS
  ) {
    return null;
  }
  return state.data;
}

/**
 * `/app` `beforeLoad`: resolves the signed-in member or ends the navigation.
 * `401` clears the query cache and redirects to `/sign-in?next=<this path>`
 * (same-origin `/app` paths only); `403` clears the cache and throws
 * `AccessRemovedError` for the neutral access-removed screen. Any other
 * failure is rethrown for the route's error state.
 */
export async function requireSession(
  queryClient: QueryClient,
  href: string,
): Promise<{ me: MeResponse }> {
  const cached = freshCachedMe(queryClient);
  if (cached) {
    return { me: cached };
  }
  try {
    const me = await apiRequest(ME_PATH, { schema: meResponseSchema });
    queryClient.setQueryData(sessionQueryKeys.me, me);
    return { me };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      queryClient.clear();
      const next = safeNextPath(href);
      throw redirect({ to: SIGN_IN_PATH, search: { next: next ?? undefined }, replace: true });
    }
    if (error instanceof ApiError && error.status === 403) {
      queryClient.clear();
      throw new AccessRemovedError();
    }
    throw error;
  }
}
