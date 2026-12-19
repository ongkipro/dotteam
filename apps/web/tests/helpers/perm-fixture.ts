import { env } from "cloudflare:workers";
import { and, asc, count, desc, eq } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../src/db/client";
import { project, type MemberRole, type MemberStatus } from "../../src/db/schema";
import type { ActorScope } from "../../src/lib/permissions/actor-scope";
import { projectVisibility } from "../../src/lib/permissions/project-visibility";

// Synthetic TASK-050 permission fixture. Pair with resetDomainTables() from
// db-domain-reset.ts. Team X: A (CTO), Director D, Staff S, suspended
// Director E; team Y: Director B; team Z: Staff C; `owner` in no team.
// P on X+Y and Q on X are owned by `owner`; R on Y is owned by D.

export const PERM_USERS = Object.freeze({
  owner: "perm-user-owner",
  a: "perm-user-a",
  b: "perm-user-b",
  c: "perm-user-c",
  d: "perm-user-d",
  e: "perm-user-e",
  s: "perm-user-s",
});

export const PERM_TEAMS = Object.freeze({
  x: "perm-team-x",
  y: "perm-team-y",
  z: "perm-team-z",
});

export const PERM_PROJECTS = Object.freeze({
  p: "perm-project-p",
  q: "perm-project-q",
  r: "perm-project-r",
});

/** Never inserted: the id a caller would use to probe an absent project. */
export const PERM_ABSENT_PROJECT_ID = "perm-project-absent";

const MEMBERS: readonly { userId: string; role: MemberRole; status: MemberStatus }[] = [
  { userId: PERM_USERS.owner, role: "owner", status: "active" },
  { userId: PERM_USERS.a, role: "cto", status: "active" },
  { userId: PERM_USERS.b, role: "director", status: "active" },
  { userId: PERM_USERS.c, role: "staff", status: "active" },
  { userId: PERM_USERS.d, role: "director", status: "active" },
  { userId: PERM_USERS.e, role: "director", status: "suspended" },
  { userId: PERM_USERS.s, role: "staff", status: "active" },
];

const TEAM_MEMBERS: readonly [teamId: string, userId: string][] = [
  [PERM_TEAMS.x, PERM_USERS.a],
  [PERM_TEAMS.x, PERM_USERS.d],
  [PERM_TEAMS.x, PERM_USERS.s],
  [PERM_TEAMS.x, PERM_USERS.e],
  [PERM_TEAMS.y, PERM_USERS.b],
  [PERM_TEAMS.z, PERM_USERS.c],
];

const PROJECTS: readonly { id: string; ownerUserId: string; teamIds: string[]; updatedAt: string }[] = [
  {
    id: PERM_PROJECTS.p,
    ownerUserId: PERM_USERS.owner,
    teamIds: [PERM_TEAMS.x, PERM_TEAMS.y],
    updatedAt: "2026-12-03T00:00:00Z",
  },
  {
    id: PERM_PROJECTS.q,
    ownerUserId: PERM_USERS.owner,
    teamIds: [PERM_TEAMS.x],
    updatedAt: "2026-12-02T00:00:00Z",
  },
  {
    id: PERM_PROJECTS.r,
    ownerUserId: PERM_USERS.d,
    teamIds: [PERM_TEAMS.y],
    updatedAt: "2026-12-01T00:00:00Z",
  },
];

/** Inserts the whole fixture in one D1 batch. */
export async function seedPermFixture(): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  for (const { userId, role, status } of MEMBERS) {
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").bind(
        userId,
        `Synthetic ${userId}`,
        `${userId}@dotteam.test`,
      ),
      env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, ?)").bind(
        `member-${userId}`,
        userId,
        role,
        status,
      ),
    );
  }
  for (const teamId of Object.values(PERM_TEAMS)) {
    statements.push(
      env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(
        teamId,
        teamId,
        teamId,
      ),
    );
  }
  for (const [teamId, userId] of TEAM_MEMBERS) {
    statements.push(
      env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(
        teamId,
        userId,
      ),
    );
  }
  for (const { id, ownerUserId, teamIds, updatedAt } of PROJECTS) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(id, id, id, ownerUserId, PERM_USERS.owner, updatedAt),
      ...teamIds.map((teamId) =>
        env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(
          id,
          teamId,
        ),
      ),
    );
  }
  await env.DB.batch(statements);
}

export function permDb(): DotteamDb {
  return createDb(env.DB);
}

// The four read shapes that must share projectVisibility(): list, detail,
// count and picker. Endpoints (TASK-039) build theirs the same way.

/** List shape: `updated_at` desc then `id`, bounded. Returns ids in order. */
export async function listVisibleProjectIds(scope: ActorScope | null): Promise<string[]> {
  const rows = await permDb()
    .select({ id: project.id })
    .from(project)
    .where(projectVisibility(scope))
    .orderBy(desc(project.updatedAt), asc(project.id))
    .limit(25);
  return rows.map((row) => row.id);
}

/** Detail shape: one id plus the predicate; `null` for hidden and absent alike. */
export async function findVisibleProject(
  scope: ActorScope | null,
  projectId: string,
): Promise<{ id: string; ownerUserId: string } | null> {
  const [row] = await permDb()
    .select({ id: project.id, ownerUserId: project.ownerUserId })
    .from(project)
    .where(and(eq(project.id, projectId), projectVisibility(scope)))
    .limit(1);
  return row ?? null;
}

/** Count shape: the visible project total a summary counter reads. */
export async function countVisibleProjects(scope: ActorScope | null): Promise<number> {
  const [row] = await permDb()
    .select({ total: count() })
    .from(project)
    .where(projectVisibility(scope));
  return row?.total ?? 0;
}

/** Picker shape: id and name ordered by name. */
export async function pickVisibleProjects(
  scope: ActorScope | null,
): Promise<{ id: string; name: string }[]> {
  return permDb()
    .select({ id: project.id, name: project.name })
    .from(project)
    .where(projectVisibility(scope))
    .orderBy(asc(project.nameNormalized), asc(project.id))
    .limit(50);
}
