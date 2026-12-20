import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { project, projectTeam, team } from "../../src/db/schema";
import { createAuth } from "../../src/lib/auth/create-auth";
import {
  SEED_PERSONAS,
  SEED_PROJECTS,
  SEED_TEAMS,
  type SeedPersona,
} from "../../src/lib/dev-seed/seed-dataset";
import {
  seedSyntheticWorkspace,
  type SeedSyntheticResult,
} from "../../src/lib/dev-seed/seed-synthetic";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import { projectVisibility } from "../../src/lib/permissions/project-visibility";
import { resetDomainTables } from "./db-domain-reset";

// TASK-041 seed fixture for the integration layer: a clean identity and
// domain state, the seed run with Better Auth's own hasher, and the project
// names a user sees through the TASK-050 visibility predicate.

/** Synthetic test-only persona password. */
export const SEED_TEST_PASSWORD = "synthetic-seed-passphrase-1";

/** Clears invitations, the mutation ledger, domain and identity rows. */
export async function resetSeedState(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM invitation"),
    env.DB.prepare("DELETE FROM verification"),
    env.DB.prepare("DELETE FROM auth_rate_limit"),
  ]);
  await resetDomainTables();
}

export async function runSeed(password = SEED_TEST_PASSWORD): Promise<SeedSyntheticResult> {
  const context = await createAuth(env).$context;
  return seedSyntheticWorkspace(env.DB, { password }, {
    hashPassword: (value) => context.password.hash(value),
  });
}

/** Project names visible to `userId` through `projectVisibility(loadActorScope(...))`, sorted. */
export async function visibleProjectNames(userId: string): Promise<string[]> {
  const db = createDb(env.DB);
  const scope = await loadActorScope(db, userId);
  const rows = await db.select({ name: project.name }).from(project).where(projectVisibility(scope));
  return rows.map((row) => row.name).toSorted();
}

/** Team names of each project, keyed by project name. */
export async function projectTeamNames(): Promise<Map<string, string[]>> {
  const db = createDb(env.DB);
  const rows = await db
    .select({ projectName: project.name, teamName: team.name })
    .from(projectTeam)
    .innerJoin(project, eq(project.id, projectTeam.projectId))
    .innerJoin(team, eq(team.id, projectTeam.teamId));
  const byProject = new Map<string, string[]>();
  for (const { projectName, teamName } of rows) {
    byProject.set(projectName, [...(byProject.get(projectName) ?? []), teamName].toSorted());
  }
  return byProject;
}

/**
 * The projects the dataset says an active persona sees: those it owns or
 * that include one of its teams (DEC-020); a suspended persona sees none.
 */
export function expectedVisibleProjectNames(persona: SeedPersona): string[] {
  if (persona.status !== "active") {
    return [];
  }
  return SEED_PROJECTS.filter(
    (seedProject) =>
      seedProject.owner === persona.key || seedProject.teams.some((key) => persona.teams.includes(key)),
  )
    .map((seedProject) => seedProject.name)
    .toSorted();
}

export function seedPersona(key: SeedPersona["key"]): SeedPersona {
  const persona = SEED_PERSONAS.find((candidate) => candidate.key === key);
  if (persona === undefined) {
    throw new Error(`unknown seed persona ${key}`);
  }
  return persona;
}

export function seedTeamName(key: (typeof SEED_TEAMS)[number]["key"]): string {
  const seedTeam = SEED_TEAMS.find((candidate) => candidate.key === key);
  if (seedTeam === undefined) {
    throw new Error(`unknown seed team ${key}`);
  }
  return seedTeam.name;
}

export async function userIdByEmail(email: string): Promise<string> {
  const row = await env.DB.prepare("SELECT id FROM user WHERE email = ?").bind(email).first<{ id: string }>();
  if (row === null) {
    throw new Error(`no user with ${email}`);
  }
  return row.id;
}
