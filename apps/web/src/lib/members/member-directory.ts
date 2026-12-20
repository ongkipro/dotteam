import type {
  MemberDirectoryItem,
  OwnerMemberDirectoryItem,
} from "@dotteam/shared/contracts/members";
import { and, asc, eq, gt, or, sql, type SQL } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { member, teamMembership, user } from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";

// Member directory (TASK-040, `identity.directory`, AC-01, DEC-020). Every
// active member reads id (user id), name, role and team ids of the active
// members. Only the `owner` also reads email, status and the membership
// version, and also sees suspended and removed members; for anyone else the
// status filter is part of the SQL, so a non-active member never reaches the
// response builder.

/** Cursor binding of the member directory (`api.pagination`). */
export const MEMBER_DIRECTORY_RESOURCE = "members";
export const MEMBER_DIRECTORY_SORT = "name:asc,id:asc";

/** Team ids of the current `user` row as a JSON array, from one correlated subquery. */
const teamIdsJsonSql = sql<string>`(SELECT json_group_array(${teamMembership.teamId}) FROM ${teamMembership} WHERE ${teamMembership.userId} = ${user.id})`;

/** Columns every active member may read; never email, status or version. */
const directoryColumns = {
  id: user.id,
  name: user.name,
  role: member.role,
  teamIdsJson: teamIdsJsonSql,
};

/** The `owner` columns: the shared ones plus email, status and version. */
const ownerDirectoryColumns = {
  ...directoryColumns,
  email: user.email,
  status: member.status,
  version: member.version,
};

/** A directory row with its keyset sort value. */
export interface MemberDirectoryRow {
  item: MemberDirectoryItem | OwnerMemberDirectoryItem;
  name: string;
}

function parseTeamIds(json: string): string[] {
  return (JSON.parse(json) as string[]).toSorted();
}

function toItem(row: { id: string; name: string; role: MemberDirectoryItem["role"]; teamIdsJson: string }): MemberDirectoryItem {
  return { id: row.id, name: row.name, role: row.role, teamIds: parseTeamIds(row.teamIdsJson) };
}

/** Keyset condition for `name` asc, `id` asc after the cursor row. */
function afterCondition(after: CursorPosition & { sortValue: string }): SQL {
  return or(gt(user.name, after.sortValue), and(eq(user.name, after.sortValue), gt(user.id, after.id))) as SQL;
}

/**
 * Up to `fetchLimit` directory rows ordered by name, then user id, after
 * `after` when set. `after.sortValue` must be the `name` of the previous
 * page's last row. A non-owner query selects neither email, status nor
 * version and filters on `status = 'active'` in SQL.
 */
export async function listMemberDirectory(
  db: DotteamDb,
  scope: ActorScope,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<MemberDirectoryRow[]> {
  const after = page.after === null ? undefined : afterCondition(page.after);
  if (scope.role === "owner") {
    const rows = await db
      .select(ownerDirectoryColumns)
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(after)
      .orderBy(asc(user.name), asc(user.id))
      .limit(page.fetchLimit);
    return rows.map((row) => ({
      item: { ...toItem(row), email: row.email, status: row.status, version: row.version },
      name: row.name,
    }));
  }
  const rows = await db
    .select(directoryColumns)
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.status, "active"), after))
    .orderBy(asc(user.name), asc(user.id))
    .limit(page.fetchLimit);
  return rows.map((row) => ({ item: toItem(row), name: row.name }));
}
