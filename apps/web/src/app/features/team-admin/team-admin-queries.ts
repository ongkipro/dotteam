import type {
  MemberDirectoryItem,
  OwnerMemberDirectoryItem,
} from "@dotteam/shared/contracts/members";
import type {
  OwnerTeamListItem,
  TeamListItem,
  TeamListResponse,
} from "@dotteam/shared/contracts/teams";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError } from "../../api/client";
import { memberQueryKeys, useMemberDirectory } from "../../api/members";
import { projectQueryKeys } from "../../api/projects";
import { teamQueryKeys, useTeamList } from "../../api/teams";
import { sessionQueryKeys } from "../session/session-query";

// Reads and cache follow-ups of the Teams settings page (TASK-052) over the
// TASK-040 hooks. The page is `owner`-only: a list or directory row without
// the owner-only fields means the caller is no longer the `owner`, and the
// page then shows nothing of it.

/** The `owner` row carries `version`; other roles get the plain row. */
export function isOwnerTeamRow(item: OwnerTeamListItem | TeamListItem): item is OwnerTeamListItem {
  return "version" in item;
}

/** The `owner` directory row adds email, status and version. */
function isOwnerDirectoryRow(
  item: OwnerMemberDirectoryItem | MemberDirectoryItem,
): item is OwnerMemberDirectoryItem {
  return "version" in item;
}

export type OwnerListState<Item> =
  | { status: "loading" }
  | { status: "error"; error: unknown; retry: () => void; retrying: boolean }
  /** The API answered with the non-owner row shape or `403`. */
  | { status: "not-owner" }
  | { status: "ready"; items: Item[] };

function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

/** Every team the `owner` may manage, page by page (`Load more teams`). */
export function useOwnerTeamList() {
  const query = useTeamList();
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  let state: OwnerListState<OwnerTeamListItem>;
  if (query.data === undefined) {
    if (query.isError) {
      state = isForbidden(query.error)
        ? { status: "not-owner" }
        : { status: "error", error: query.error, retry: () => void query.refetch(), retrying: query.isFetching };
    } else {
      state = { status: "loading" };
    }
  } else if (!items.every(isOwnerTeamRow)) {
    state = { status: "not-owner" };
  } else {
    state = { status: "ready", items: items.filter(isOwnerTeamRow) };
  }
  return {
    state,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    /** A failed "load more" keeps the rows already shown. */
    nextPageFailed: query.isFetchNextPageError,
    fetchNextPage: () => void query.fetchNextPage(),
  };
}

/**
 * The whole member directory (owner rows), for the add and remove pickers.
 * Pages are followed to the end, so no member is missing from a picker.
 */
export function useOwnerMemberDirectory(): OwnerListState<OwnerMemberDirectoryItem> {
  const query = useMemberDirectory();
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);

  if (query.isError) {
    if (isForbidden(query.error)) return { status: "not-owner" };
    return {
      status: "error",
      error: query.error,
      retry: () => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch()),
      retrying: query.isFetching,
    };
  }
  if (query.data === undefined || hasNextPage) {
    return { status: "loading" };
  }
  const rows = query.data.pages.flatMap((page) => page.items);
  if (!rows.every(isOwnerDirectoryRow)) {
    return { status: "not-owner" };
  }
  return { status: "ready", items: rows.filter(isOwnerDirectoryRow) };
}

/** What the page refreshes around a team command. */
export function useTeamCommandFollowUp() {
  const queryClient = useQueryClient();
  return {
    /**
     * After a committed command. The TASK-040 hook already refreshes teams and
     * the member directory; project rows embed team names, so projects too.
     */
    committed: () => queryClient.invalidateQueries({ queryKey: projectQueryKeys.all }),
    /** After a refusal: a `403` re-checks `/api/v1/me`, so a lost `owner` role reaches the shell. */
    refused: async (error: unknown) => {
      if (isForbidden(error)) {
        await queryClient.invalidateQueries({ queryKey: sessionQueryKeys.me });
      }
    },
    /**
     * After `409 VERSION_CONFLICT`: reloads the team list and the directory and
     * returns the team as it is now, or `null` when the reload brought no
     * newer version than `stale`.
     */
    reloadTeam: async (stale: OwnerTeamListItem): Promise<OwnerTeamListItem | null> => {
      await Promise.all([
        queryClient.refetchQueries({ queryKey: teamQueryKeys.list(), exact: true }),
        queryClient.refetchQueries({ queryKey: memberQueryKeys.directory(), exact: true }),
      ]);
      const data = queryClient.getQueryData<InfiniteData<TeamListResponse>>(teamQueryKeys.list());
      const latest = data?.pages
        .flatMap((page) => page.items)
        .find((item) => item.id === stale.id);
      if (latest === undefined || !isOwnerTeamRow(latest) || latest.version <= stale.version) {
        return null;
      }
      return latest;
    },
  };
}

/** `1 member`, `3 members`: counts are text, not badges. */
export function memberCountLabel(count: number): string {
  return count === 1 ? "1 member" : `${count} members`;
}

/** A directory row's display name; the email stands in for an empty name. */
export function memberDisplayName(member: OwnerMemberDirectoryItem): string {
  return member.name.trim() === "" ? member.email : member.name;
}
