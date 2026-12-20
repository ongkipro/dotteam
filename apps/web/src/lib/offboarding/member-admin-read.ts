import {
  MEMBER_OWNED_PROJECTS_MAX,
  type MemberOwnedProject,
} from "@dotteam/shared/contracts/member-admin";
import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { member, project, projectTeam, teamMembership, user, type MemberRole, type MemberStatus } from "../../db/schema";

// Reads behind owner-only member administration (TASK-051,
// `identity.offboarding`): the target membership addressed by user id, the
// open projects a member is accountable owner of, and the owner directory row
// a command answers with. The caller is the `owner`, who sees every project
// (TASK-050), so no visibility predicate applies.

/** Lifecycles in which a project needs an accountable owner (docs/spec/09). */
export const OPEN_PROJECT_LIFECYCLES = ["draft", "active", "on_hold"] as const;

/** The membership a command targets, resolved from the user id in the path. */
export interface MemberTarget {
  memberId: string;
  userId: string;
  role: MemberRole;
  status: MemberStatus;
  version: number;
}

/** The target membership of `userId`, or `null` when the user has no `member` row. */
export async function findMemberTarget(db: DotteamDb, userId: string): Promise<MemberTarget | null> {
  const [row] = await db
    .select({
      memberId: member.id,
      userId: member.userId,
      role: member.role,
      status: member.status,
      version: member.version,
    })
    .from(member)
    .where(eq(member.userId, userId))
    .limit(1);
  return row ?? null;
}

/** Participating team ids of the current `project` row as a JSON array, from one correlated subquery. */
const projectTeamIdsJsonSql = sql<string>`(SELECT json_group_array(${projectTeam.teamId}) FROM ${projectTeam} WHERE ${projectTeam.projectId} = ${project.id})`;

function parseIds(json: string): string[] {
  return (JSON.parse(json) as string[]).toSorted();
}

/**
 * Open projects `userId` is accountable owner of, ordered by normalized name, then id;
 * at most `limit` rows.
 */
export async function listOwnedOpenProjects(
  db: DotteamDb,
  userId: string,
  limit: number,
): Promise<MemberOwnedProject[]> {
  const rows = await db
    .select({
      id: project.id,
      name: project.name,
      lifecycle: project.lifecycle,
      needsOwner: project.needsOwner,
      version: project.version,
      teamIdsJson: projectTeamIdsJsonSql,
    })
    .from(project)
    .where(and(eq(project.ownerUserId, userId), inArray(project.lifecycle, OPEN_PROJECT_LIFECYCLES)))
    .orderBy(asc(project.nameNormalized), asc(project.id))
    .limit(limit);
  return rows.map(({ teamIdsJson, ...row }) => ({ ...row, teamIds: parseIds(teamIdsJson) }));
}

/** The owned-projects read: at most `MEMBER_OWNED_PROJECTS_MAX` rows plus whether more exist. */
export async function readOwnedOpenProjects(
  db: DotteamDb,
  userId: string,
): Promise<{ items: MemberOwnedProject[]; truncated: boolean }> {
  const rows = await listOwnedOpenProjects(db, userId, MEMBER_OWNED_PROJECTS_MAX + 1);
  return { items: rows.slice(0, MEMBER_OWNED_PROJECTS_MAX), truncated: rows.length > MEMBER_OWNED_PROJECTS_MAX };
}

/**
 * Projects of any lifecycle `userId` still owns with `needs_owner` set (what a
 * reinstatement clears), ordered by id; at most `limit` rows.
 */
export async function listFlaggedOwnedProjects(
  db: DotteamDb,
  userId: string,
  limit: number,
): Promise<{ id: string; version: number }[]> {
  return db
    .select({ id: project.id, version: project.version })
    .from(project)
    .where(and(eq(project.ownerUserId, userId), eq(project.needsOwner, true)))
    .orderBy(asc(project.id))
    .limit(limit);
}

/** Name, lifecycle and version of each listed project that exists, ordered by name, then id. */
export async function findProjectStates(
  db: DotteamDb,
  projectIds: readonly string[],
): Promise<{ id: string; name: string; lifecycle: MemberOwnedProject["lifecycle"]; version: number }[]> {
  if (projectIds.length === 0) {
    return [];
  }
  return db
    .select({ id: project.id, name: project.name, lifecycle: project.lifecycle, version: project.version })
    .from(project)
    .where(inArray(project.id, [...projectIds]))
    .orderBy(asc(project.name), asc(project.id));
}

const memberTeamIdsJsonSql = sql<string>`(SELECT json_group_array(${teamMembership.teamId}) FROM ${teamMembership} WHERE ${teamMembership.userId} = ${user.id})`;

/** The `owner` directory row (TASK-040 field allowlist) of `userId`, or `null`. */
export async function findOwnerMemberItem(
  db: DotteamDb,
  userId: string,
): Promise<OwnerMemberDirectoryItem | null> {
  const [row] = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      role: member.role,
      status: member.status,
      version: member.version,
      teamIdsJson: memberTeamIdsJsonSql,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.userId, userId))
    .limit(1);
  if (row === undefined) {
    return null;
  }
  const { teamIdsJson, ...item } = row;
  return { ...item, teamIds: parseIds(teamIdsJson) };
}
