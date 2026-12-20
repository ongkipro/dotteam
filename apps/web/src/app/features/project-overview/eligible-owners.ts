import type {
  MemberDirectoryItem,
  OwnerMemberDirectoryItem,
} from "@dotteam/shared/contracts/members";
import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { useEffect } from "react";
import { useMemberDirectory } from "../../api/members";

/** One choice of the Assign owner dialog. */
export interface EligibleOwner {
  id: string;
  name: string;
  role: "owner" | "director" | "cto";
  /** Names of the project's participating teams this leader belongs to (empty for `owner`). */
  sharedTeamNames: string[];
}

/**
 * Members who may become the project's accountable owner (the TASK-050 rule,
 * `checkAccountableOwnerEligibility`): the `owner`, or an active Director or
 * CTO in at least one participating team. The current owner is left out, and
 * a row with a non-active `status` (the `owner` directory carries it) is never
 * eligible. Directory order (by name) is kept. The Worker re-checks
 * eligibility in the writing transaction, so this list only narrows choices.
 */
export function eligibleAccountableOwners(
  members: readonly (MemberDirectoryItem | OwnerMemberDirectoryItem)[],
  project: Pick<ProjectDetail, "owner" | "teams">,
): EligibleOwner[] {
  const teamNames = new Map(project.teams.map((team) => [team.id, team.name]));
  return members.flatMap((member): EligibleOwner[] => {
    if (member.id === project.owner.id) return [];
    if ("status" in member && member.status !== "active") return [];
    if (member.role === "owner") {
      return [{ id: member.id, name: member.name, role: member.role, sharedTeamNames: [] }];
    }
    if (member.role !== "director" && member.role !== "cto") return [];
    const sharedTeamNames = member.teamIds.flatMap((teamId) => {
      const name = teamNames.get(teamId);
      return name === undefined ? [] : [name];
    });
    return sharedTeamNames.length > 0
      ? [{ id: member.id, name: member.name, role: member.role, sharedTeamNames }]
      : [];
  });
}

/**
 * The whole member directory (every page, followed automatically while the
 * dialog is open) narrowed to eligible owners. `status` stays `pending` until
 * the last page has arrived, so a partial list is never offered as complete.
 */
export function useEligibleOwners(project: Pick<ProjectDetail, "owner" | "teams">) {
  const directory = useMemberDirectory();
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = directory;

  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);

  const complete = directory.isSuccess && !hasNextPage;
  return {
    status: isError ? ("error" as const) : complete ? ("ready" as const) : ("pending" as const),
    owners: complete
      ? eligibleAccountableOwners(
          directory.data.pages.flatMap((page) => page.items),
          project,
        )
      : [],
    refetching: directory.isRefetching,
    retry: () => void directory.refetch(),
  };
}
