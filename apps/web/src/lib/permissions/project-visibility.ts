import { sql, type SQL } from "drizzle-orm";
import { project, projectTeam, teamMembership } from "../../db/schema";
import type { ActorScope } from "./actor-scope";

/**
 * The single project read predicate (TASK-050, DEC-020, AC-01, AC-14). Every
 * project detail, list, count and picker query adds this fragment to its
 * WHERE clause over the unaliased `project` table, so a hidden project and an
 * absent one return the same empty result.
 *
 * - No scope (missing or non-active member): matches nothing.
 * - `owner`: matches every project.
 * - Others: the project's accountable owner, or a member of a participating
 *   team. Team membership is read by a correlated subquery on
 *   `team_membership` at query time, so the fragment binds the actor's user id
 *   twice whatever the number of teams (no per-team parameters).
 */
export function projectVisibility(scope: ActorScope | null): SQL {
  if (scope === null) {
    return sql`0 = 1`;
  }
  if (scope.role === "owner") {
    return sql`1 = 1`;
  }
  return sql`(${project.ownerUserId} = ${scope.userId} OR EXISTS (SELECT 1 FROM ${projectTeam} INNER JOIN ${teamMembership} ON ${teamMembership.teamId} = ${projectTeam.teamId} WHERE ${projectTeam.projectId} = ${project.id} AND ${teamMembership.userId} = ${scope.userId}))`;
}
