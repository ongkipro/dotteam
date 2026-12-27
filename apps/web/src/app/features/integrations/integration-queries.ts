import type {
  GithubMapping,
  GithubMappingListResponse,
  PersonalAccessToken,
  PersonalAccessTokenListResponse,
} from "@dotteam/shared/contracts/integrations";
import type {
  MemberDirectoryItem,
  OwnerMemberDirectoryItem,
} from "@dotteam/shared/contracts/members";
import type { ProjectListItem } from "@dotteam/shared/contracts/projects";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useEffect } from "react";
import { integrationQueryKeys, shouldRetryIntegrationRead } from "../../api/integrations";
import { useMemberDirectory } from "../../api/members";
import { useProjectList } from "../../api/projects";
import { sessionQueryKeys } from "../session/session-query";
import { isForbiddenError } from "./integration-logic";

// Picker reads and conflict reload helpers for Integrations (`ui.integrations`,
// TASK-130). All queries respect role visibility and page cursors.

function isOwnerMemberRow(
  item: MemberDirectoryItem | OwnerMemberDirectoryItem,
): item is OwnerMemberDirectoryItem {
  return "status" in item;
}

export type PickerState<Item> =
  | { status: "loading" }
  | { status: "error"; error: unknown; retry: () => void; retrying: boolean }
  | { status: "not-owner" }
  | { status: "ready"; items: Item[] };

/** Active members the owner may issue a personal access token for. */
export function useActiveMembersForTokens(enabled: boolean): PickerState<OwnerMemberDirectoryItem> {
  const query = useMemberDirectory({
    enabled,
    networkMode: "always",
    retry: shouldRetryIntegrationRead,
  });
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = query;

  useEffect(() => {
    if (enabled && hasNextPage && !isFetchingNextPage && !isError) {
      void fetchNextPage();
    }
  }, [enabled, hasNextPage, isFetchingNextPage, isError, fetchNextPage]);

  if (!enabled) return { status: "loading" };
  if (isForbiddenError(query.error)) return { status: "not-owner" };
  // A failed refresh keeps a list that was already read to its end.
  if (query.isError && (query.data === undefined || hasNextPage)) {
    return {
      status: "error",
      error: query.error,
      retry: () => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch()),
      retrying: query.isFetching,
    };
  }
  if (query.data === undefined || hasNextPage) return { status: "loading" };

  const allRows = query.data.pages.flatMap((page) => page.items);
  if (!allRows.every(isOwnerMemberRow)) return { status: "not-owner" };
  return {
    status: "ready",
    items: allRows.filter((member) => member.status === "active"),
  };
}

/** Projects the caller can see, followed across every cursor page. */
export function useVisibleProjectsForMappings(enabled: boolean): PickerState<ProjectListItem> {
  const query = useProjectList(
    {},
    {
      enabled,
      networkMode: "always",
      retry: shouldRetryIntegrationRead,
    },
  );
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = query;

  useEffect(() => {
    if (enabled && hasNextPage && !isFetchingNextPage && !isError) {
      void fetchNextPage();
    }
  }, [enabled, hasNextPage, isFetchingNextPage, isError, fetchNextPage]);

  if (!enabled) return { status: "loading" };
  if (query.isError && (query.data === undefined || hasNextPage)) {
    return {
      status: "error",
      error: query.error,
      retry: () => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch()),
      retrying: query.isFetching,
    };
  }
  if (query.data === undefined || hasNextPage) return { status: "loading" };

  return {
    status: "ready",
    items: query.data.pages.flatMap((page) => page.items),
  };
}

/** Reloads lists after a `409 VERSION_CONFLICT` and re-checks `/api/v1/me` after a `403`. */
export function useIntegrationsFollowUp() {
  const queryClient = useQueryClient();
  return {
    recheckSession: async (error: unknown) => {
      if (isForbiddenError(error)) {
        await queryClient.invalidateQueries({ queryKey: sessionQueryKeys.me });
      }
    },
    refreshTokens: () => queryClient.invalidateQueries({ queryKey: integrationQueryKeys.tokens() }),
    refreshMappings: () => queryClient.invalidateQueries({ queryKey: integrationQueryKeys.githubMappings() }),
    reloadToken: async (stale: PersonalAccessToken): Promise<PersonalAccessToken | null> => {
      await queryClient.refetchQueries({ queryKey: integrationQueryKeys.tokens(), exact: true });
      const data = queryClient.getQueryData<InfiniteData<PersonalAccessTokenListResponse>>(
        integrationQueryKeys.tokens(),
      );
      const latest = data?.pages.flatMap((page) => page.items).find((item) => item.id === stale.id);
      if (!latest || latest.version <= stale.version) return null;
      return latest;
    },
    reloadMapping: async (stale: GithubMapping): Promise<GithubMapping | null> => {
      await queryClient.refetchQueries({ queryKey: integrationQueryKeys.githubMappings(), exact: true });
      const data = queryClient.getQueryData<InfiniteData<GithubMappingListResponse>>(
        integrationQueryKeys.githubMappings(),
      );
      const latest = data?.pages.flatMap((page) => page.items).find((item) => item.id === stale.id);
      if (!latest || latest.version <= stale.version) return null;
      return latest;
    },
  };
}
