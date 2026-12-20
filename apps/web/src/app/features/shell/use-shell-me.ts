import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { meQueryOptions, type MeResponse } from "../session/session-query";

const appRoute = getRouteApi("/app");

/**
 * The signed-in member inside `/app`: the live `/api/v1/me` query (a refetch
 * picks up a role change), else the answer the `/app` `beforeLoad` boundary
 * confirmed for this navigation.
 */
export function useShellMe(): MeResponse {
  const { me: confirmed } = appRoute.useRouteContext();
  const { data } = useQuery(meQueryOptions);
  return data ?? confirmed;
}
