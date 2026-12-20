import type { OwnerTeamListItem, TeamListItem } from "@dotteam/shared/contracts/teams";
import { and, asc, eq, gt, or, sql, type SQL } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { team } from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";

// Team reads (TASK-040, `identity.teams`). Every active member may list teams;
// rows come from an explicit field allowlist and only the `owner` row carries
// `version`. `memberCount` counts active members only, so the number is the
// same for every role and never reveals a suspended or removed member.

/** Cursor binding of the team list (`api.pagination`). */
export const TEAM_LIST_RESOURCE = "teams";
export const TEAM_LIST_SORT = "name_normalized:asc,id:asc";

// Drizzle leaves column names unqualified in a single-table select, so the
// correlated subqueries name every table and column explicitly.
const activeMemberCountSql = sql<number>`(SELECT COUNT(*) FROM "team_membership" AS "counted"
  INNER JOIN "member" AS "counted_member"
    ON "counted_member"."user_id" = "counted"."user_id" AND "counted_member"."status" = 'active'
  WHERE "counted"."team_id" = "team"."id")`;

function teamColumns(scope: ActorScope) {
  return {
    id: team.id,
    name: team.name,
    nameNormalized: team.nameNormalized,
    version: team.version,
    memberCount: activeMemberCountSql,
    isMember: sql<number>`EXISTS (SELECT 1 FROM "team_membership" AS "own" WHERE "own"."team_id" = "team"."id" AND "own"."user_id" = ${scope.userId})`,
  };
}

interface TeamRow {
  id: string;
  name: string;
  nameNormalized: string;
  version: number;
  memberCount: number;
  isMember: number;
}

/** A team list row with its keyset sort value. */
export interface TeamListRow {
  item: TeamListItem | OwnerTeamListItem;
  nameNormalized: string;
}

function toOwnerItem(row: TeamRow): OwnerTeamListItem {
  return {
    id: row.id,
    name: row.name,
    memberCount: row.memberCount,
    isMember: row.isMember === 1,
    version: row.version,
  };
}

function toItem(scope: ActorScope, row: TeamRow): TeamListItem | OwnerTeamListItem {
  if (scope.role === "owner") {
    return toOwnerItem(row);
  }
  return {
    id: row.id,
    name: row.name,
    memberCount: row.memberCount,
    isMember: row.isMember === 1,
  };
}

/** Keyset condition for `name_normalized` asc, `id` asc after the cursor row. */
function afterCondition(after: CursorPosition & { sortValue: string }): SQL {
  return or(
    gt(team.nameNormalized, after.sortValue),
    and(eq(team.nameNormalized, after.sortValue), gt(team.id, after.id)),
  ) as SQL;
}

/**
 * Up to `fetchLimit` teams ordered by normalized name, then id, after `after`
 * when set. `after.sortValue` must be the `nameNormalized` of the previous
 * page's last row.
 */
export async function listTeams(
  db: DotteamDb,
  scope: ActorScope,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<TeamListRow[]> {
  const rows = await db
    .select(teamColumns(scope))
    .from(team)
    .where(page.after === null ? undefined : afterCondition(page.after))
    .orderBy(asc(team.nameNormalized), asc(team.id))
    .limit(page.fetchLimit);
  return rows.map((row) => ({ item: toItem(scope, row), nameNormalized: row.nameNormalized }));
}

/** One team in the `owner` row shape (team command responses), or `null`. */
export async function findOwnerTeam(
  db: DotteamDb,
  scope: ActorScope,
  teamId: string,
): Promise<OwnerTeamListItem | null> {
  const [row] = await db.select(teamColumns(scope)).from(team).where(eq(team.id, teamId)).limit(1);
  return row === undefined ? null : toOwnerItem(row);
}
