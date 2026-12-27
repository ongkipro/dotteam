import { asc, eq } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type * as schema from "../../db/schema";
import { member, teamMembership, type MemberRole } from "../../db/schema";

// TASK-050 actor scope (DEC-020, docs/spec/06 §Permissions): the role and team
// ids that decide what a signed-in member may see and do on this request. The
// database type is spelled out instead of imported from `db/client`, whose
// Worker globals the Node unit tests that load the guard's tables do not have.

/** Authority of one active member for the current request. */
export interface ActorScope {
  /** `user.id` of the actor. */
  readonly userId: string;
  readonly role: MemberRole;
  /** Teams the actor belongs to, sorted ascending. */
  readonly teamIds: readonly string[];
}

/**
 * Reads the actor's role, status and team ids from D1 in one `batch()` (one
 * SQLite transaction, so membership and team rows come from the same
 * snapshot). Called on every request and never cached (DEC-004 next-request
 * revocation). Returns `null` for a missing, `suspended` or `removed` member:
 * a non-active member has no scope.
 */
export async function loadActorScope(
  db: DrizzleD1Database<typeof schema>,
  userId: string,
): Promise<ActorScope | null> {
  const [memberRows, teamRows] = await db.batch([
    db
      .select({ role: member.role, status: member.status })
      .from(member)
      .where(eq(member.userId, userId))
      .limit(1),
    db
      .select({ teamId: teamMembership.teamId })
      .from(teamMembership)
      .where(eq(teamMembership.userId, userId))
      .orderBy(asc(teamMembership.teamId)),
  ]);
  const [membership] = memberRows;
  if (membership?.status !== "active") {
    return null;
  }
  return Object.freeze({
    userId,
    role: membership.role,
    teamIds: Object.freeze(teamRows.map((row) => row.teamId)),
  });
}
