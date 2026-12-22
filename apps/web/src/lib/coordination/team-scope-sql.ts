import { sql, type SQL } from "drizzle-orm";
import type { ActorScope } from "../permissions/actor-scope";

// Team scope of the TASK-084 reads (`B03-L2-01`, `B03-L2-12`, `B03-L2-13`):
// the `owner` sees every team; any other member sees only the teams they
// belong to, read from `team_membership` inside the same statement. A team
// outside scope reads like an absent one: Team Workspace answers 404, and a
// search or calendar `teamId` filter matches nothing. Project rows inside a
// team-scoped read still pass the single TASK-050 project predicate
// (`project-visibility-sql.ts`); this fragment only decides which team ids a
// reader may name.

/**
 * `teamId` (a bound value or a column fragment) is a team `scope` may name:
 * always for the `owner`, else when the actor is a member of it now. No
 * scope matches nothing. Binds the actor's user id once for non-owners.
 */
export function teamInScope(scope: ActorScope | null, teamId: SQL): SQL {
  if (scope === null) {
    return sql`0 = 1`;
  }
  if (scope.role === "owner") {
    return sql`1 = 1`;
  }
  return sql`EXISTS (SELECT 1 FROM "team_membership" AS "scope_team_membership"
    WHERE "scope_team_membership"."team_id" = ${teamId} AND "scope_team_membership"."user_id" = ${scope.userId})`;
}

/**
 * The cursor binding of a scoped read: the actor's role and sorted team ids
 * as loaded on this request. A cursor signed under one scope is refused once
 * the actor's role or team set changes (team removal, demotion), so a page
 * chain never continues across a permission change (docs/spec/07
 * §Lists/search, AC-INT-12).
 */
export function scopeCursorBinding(scope: ActorScope): { role: string; teamIds: readonly string[] } {
  return { role: scope.role, teamIds: [...scope.teamIds] };
}
