import { ROLE_LABELS, WIB_TIME_ZONE } from "@dotteam/shared";
import type { MemberOwnedProject } from "@dotteam/shared/contracts/member-admin";
import type {
  InvitationListItem,
  InvitationListStatus,
  MemberDirectoryItem,
  MemberDirectoryResponse,
  MemberStatus,
  OwnerMemberDirectoryItem,
} from "@dotteam/shared/contracts/members";
import type { OwnerTeamListItem, TeamListItem } from "@dotteam/shared/contracts/teams";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError } from "../../api/client";
import { memberQueryKeys, useInvitationList, useMemberDirectory } from "../../api/members";
import { projectQueryKeys } from "../../api/projects";
import { teamQueryKeys, useTeamList } from "../../api/teams";
import { sessionQueryKeys } from "../session/session-query";

// Reads and cache follow-ups of the Members settings page (`ui.member-admin`,
// TASK-047) over the TASK-040 and TASK-051 hooks. The page is `owner`-only: a
// `403` or a directory row without the owner-only fields means the caller is
// no longer the `owner`, and the page then shows nothing of it. No one-time
// invitation or recovery URL ever passes through this module or the query
// cache; those live only in their dialog's component state.

export type OwnerListState<Item> =
  | { status: "loading" }
  | { status: "error"; retry: () => void; retrying: boolean }
  /** The API answered with the non-owner row shape or `403`. */
  | { status: "not-owner" }
  | { status: "ready"; items: Item[] };

/** The `owner` directory row adds email, status and version. */
export function isOwnerDirectoryRow(
  item: OwnerMemberDirectoryItem | MemberDirectoryItem,
): item is OwnerMemberDirectoryItem {
  return "version" in item;
}

function isOwnerTeamRow(item: OwnerTeamListItem | TeamListItem): item is OwnerTeamListItem {
  return "version" in item;
}

export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

/** The member directory as the `owner` sees it, page by page (`Load more members`). */
export function useOwnerMemberRows() {
  const query = useMemberDirectory();
  let state: OwnerListState<OwnerMemberDirectoryItem>;
  if (query.data === undefined) {
    if (query.isError) {
      state = isForbidden(query.error)
        ? { status: "not-owner" }
        : { status: "error", retry: () => void query.refetch(), retrying: query.isFetching };
    } else {
      state = { status: "loading" };
    }
  } else {
    const rows = query.data.pages.flatMap((page) => page.items);
    state = rows.every(isOwnerDirectoryRow)
      ? { status: "ready", items: rows.filter(isOwnerDirectoryRow) }
      : { status: "not-owner" };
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
 * The whole member directory (owner rows), for the transfer pickers. Pages
 * are followed to the end, so no eligible leader is missing from a picker.
 */
export function useWholeOwnerDirectory(): OwnerListState<OwnerMemberDirectoryItem> {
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

/**
 * Every team (owner rows carry the team `version` the team-membership
 * commands send). Pages are followed to the end so every team id has a name.
 */
export function useWholeTeamList(): OwnerListState<OwnerTeamListItem> {
  const query = useTeamList();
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
      retry: () => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch()),
      retrying: query.isFetching,
    };
  }
  if (query.data === undefined || hasNextPage) {
    return { status: "loading" };
  }
  const rows = query.data.pages.flatMap((page) => page.items);
  if (!rows.every(isOwnerTeamRow)) {
    return { status: "not-owner" };
  }
  return { status: "ready", items: rows.filter(isOwnerTeamRow) };
}

/** Invitations, newest first, page by page (`Load more invitations`). */
export function useInvitationRows() {
  const query = useInvitationList();
  let state: OwnerListState<InvitationListItem>;
  if (query.data === undefined) {
    if (query.isError) {
      state = isForbidden(query.error)
        ? { status: "not-owner" }
        : { status: "error", retry: () => void query.refetch(), retrying: query.isFetching };
    } else {
      state = { status: "loading" };
    }
  } else {
    state = { status: "ready", items: query.data.pages.flatMap((page) => page.items) };
  }
  return {
    state,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    nextPageFailed: query.isFetchNextPageError,
    fetchNextPage: () => void query.fetchNextPage(),
  };
}

/** What the dialogs refresh around a member, invitation or team-membership command. */
export function useMemberCommandFollowUp() {
  const queryClient = useQueryClient();
  return {
    /**
     * After a committed team-membership change: the TASK-040 hooks refresh
     * teams and the directory; the projects a member sees change too.
     */
    teamsChanged: () => queryClient.invalidateQueries({ queryKey: projectQueryKeys.all }),
    /** After a refused team-membership change: reload team versions and member teams. */
    teamsRefused: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: teamQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: memberQueryKeys.directory() }),
      ]),
    /** After an invitation was created or revoked: the invitation list changes. */
    invitationsChanged: () => queryClient.invalidateQueries({ queryKey: memberQueryKeys.invitations() }),
    /** After a refusal: a `403` re-checks `/api/v1/me`, so a lost `owner` role reaches the shell. */
    refused: async (error: unknown) => {
      if (isForbidden(error)) {
        await queryClient.invalidateQueries({ queryKey: sessionQueryKeys.me });
      }
    },
    /** Same, for an `/api/auth/*` refusal that carries only its HTTP status. */
    refusedWithStatus: async (status: number) => {
      if (status === 403) {
        await queryClient.invalidateQueries({ queryKey: sessionQueryKeys.me });
      }
    },
    /**
     * After `409 VERSION_CONFLICT`: reloads the directory and returns the
     * member as it is now, or `null` when the reload brought no newer version.
     */
    reloadMember: async (stale: OwnerMemberDirectoryItem): Promise<OwnerMemberDirectoryItem | null> => {
      await queryClient.refetchQueries({ queryKey: memberQueryKeys.directory(), exact: true });
      const data = queryClient.getQueryData<InfiniteData<MemberDirectoryResponse>>(memberQueryKeys.directory());
      const latest = data?.pages.flatMap((page) => page.items).find((item) => item.id === stale.id);
      if (latest === undefined || !isOwnerDirectoryRow(latest) || latest.version <= stale.version) {
        return null;
      }
      return latest;
    },
  };
}

export const MEMBER_STATUS_TEXT: Readonly<Record<MemberStatus, string>> = {
  active: "Active",
  suspended: "Suspended",
  removed: "Removed",
};

export const INVITATION_STATUS_TEXT: Readonly<Record<InvitationListStatus, string>> = {
  pending: "Pending",
  accepted: "Accepted",
  revoked: "Revoked",
  expired: "Expired",
};

/** `owner` is shown as the workspace owner; the other roles by their label. */
export function roleText(role: OwnerMemberDirectoryItem["role"]): string {
  return role === "owner" ? "Workspace owner" : ROLE_LABELS[role];
}

/** A directory row's display name; the email stands in for an empty name. */
export function memberDisplayName(member: Pick<OwnerMemberDirectoryItem, "name" | "email">): string {
  return member.name.trim() === "" ? member.email : member.name;
}

/** Team names of a member, in the member's (sorted id) order; unknown ids are skipped. */
export function teamNamesOf(teamIds: readonly string[], teams: ReadonlyMap<string, string>): string[] {
  return teamIds.flatMap((teamId) => {
    const name = teams.get(teamId);
    return name === undefined ? [] : [name];
  });
}

const instantFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  hourCycle: "h23",
  timeZone: WIB_TIME_ZONE,
});

/** `2027-01-11T02:30:00Z` → `Jan 11, 2027, 09:30 WIB`. */
export function formatWibInstant(instant: string): string {
  return `${instantFormat.format(new Date(instant))} WIB`;
}

/** One choice of a transfer picker. */
export interface EligibleLeader {
  id: string;
  name: string;
  role: "owner" | "director" | "cto";
  /** Names of the project's participating teams this leader belongs to (empty for `owner`). */
  sharedTeamNames: string[];
}

/**
 * Who may take over a project from `leaving` (the TASK-050 rule the Worker
 * re-checks in the writing batch): the `owner`, or an active Director or CTO
 * in at least one of the project's teams, never the leaving member.
 */
export function eligibleLeaders(
  members: readonly OwnerMemberDirectoryItem[],
  project: Pick<MemberOwnedProject, "teamIds">,
  leavingUserId: string,
  teams: ReadonlyMap<string, string>,
): EligibleLeader[] {
  const projectTeams = new Set(project.teamIds);
  return members.flatMap((member): EligibleLeader[] => {
    if (member.id === leavingUserId || member.status !== "active") return [];
    const name = memberDisplayName(member);
    if (member.role === "owner") {
      return [{ id: member.id, name, role: "owner", sharedTeamNames: [] }];
    }
    if (member.role !== "director" && member.role !== "cto") return [];
    const shared = member.teamIds.filter((teamId) => projectTeams.has(teamId));
    return shared.length > 0
      ? [{ id: member.id, name, role: member.role, sharedTeamNames: teamNamesOf(shared, teams) }]
      : [];
  });
}
