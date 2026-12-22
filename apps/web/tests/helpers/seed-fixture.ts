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
import type { SeedExecutionCreated } from "../../src/lib/dev-seed/seed-execution";
import { seedExecutionPlan } from "../../src/lib/dev-seed/seed-execution-dataset";
import {
  seedSyntheticWorkspace,
  type SeedSyntheticResult,
} from "../../src/lib/dev-seed/seed-synthetic";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import { projectVisibility } from "../../src/lib/permissions/project-visibility";
import type { SeedCoordinationCreated } from "../../src/lib/dev-seed/seed-coordination";
import { seedCoordinationPlan } from "../../src/lib/dev-seed/seed-coordination-dataset";
import { resetCoordinationTables } from "./db-coordination-reset";
import { resetDomainTables } from "./db-domain-reset";
import { resetExecutionTables } from "./db-execution-reset";

// TASK-041/TASK-066/TASK-085 seed fixture for the integration layer: a clean
// identity, domain, execution, coordination and file state, the seed run with Better Auth's own
// hasher and the test R2 bucket, and the project names a user sees through
// the TASK-050 visibility predicate.

/**
 * A full seed run writes several hundred guarded commands; under the whole
 * suite's load it takes longer than Vitest's 5 s test and 10 s hook defaults.
 */
export const SEED_RUN_TIMEOUT_MS = 120_000;

/** Synthetic test-only persona password. */
export const SEED_TEST_PASSWORD = "synthetic-seed-passphrase-1";

/** Clears invitations, the mutation ledger, coordination, execution, file, domain and identity rows and R2 objects. */
export async function resetSeedState(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM invitation"),
    env.DB.prepare("DELETE FROM verification"),
    env.DB.prepare("DELETE FROM auth_rate_limit"),
  ]);
  await resetCoordinationTables();
  await resetExecutionTables();
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  const objects = await env.FILES.list();
  if (objects.objects.length > 0) {
    await env.FILES.delete(objects.objects.map((object) => object.key));
  }
  await resetDomainTables();
}

/**
 * Runs the seed with the test R2 bucket, so the file evidence upload runs
 * (workerd); `now` fixes the clock that decides the seeded WIB day.
 */
export async function runSeed(password = SEED_TEST_PASSWORD, now?: number): Promise<SeedSyntheticResult> {
  const context = await createAuth(env).$context;
  return seedSyntheticWorkspace(env.DB, { password }, {
    hashPassword: (value) => context.password.hash(value),
    files: env.FILES,
    ...(now === undefined ? {} : { now }),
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

/**
 * What a first run on an empty store creates in the TASK-066 execution part
 * with the test R2 bucket: one per task, step, update write, comment, file
 * upload and check-in of the plan, plus the TASK-085 coordination tasks and
 * their steps (the plans' shapes do not depend on the date).
 */
export function expectedExecutionCreated(): SeedExecutionCreated {
  const plan = seedExecutionPlan("2027-01-15");
  const taskPlans = [...plan.beforeSuspension, ...plan.tasks, ...seedCoordinationPlan("2027-01-15").tasks];
  const steps = taskPlans.flatMap((taskPlan) => taskPlan.steps);
  return {
    tasks: taskPlans.length,
    taskWrites: steps.length,
    updateWrites: plan.updates.reduce((sum, update) => sum + 2 + (update.amendedSummary === null ? 0 : 1), 0),
    comments:
      steps.filter((step) => step.kind === "comment").length +
      plan.updates.reduce((sum, update) => sum + update.comments.length, 0),
    files: steps.filter((step) => step.kind === "fileEvidence").length,
    checkins: 1,
  };
}

/** What a first run creates in the TASK-085 coordination part: one per write of the plan. */
export function expectedCoordinationCreated(): SeedCoordinationCreated {
  const plan = seedCoordinationPlan("2027-01-15");
  const milestones = plan.projects.flatMap((project) => project.baselines.flatMap((baseline) => baseline.addMilestones));
  return {
    lifecycleChanges: plan.projects.reduce((sum, project) => sum + (project.start ? 1 : 0) + (project.pause ? 1 : 0), 0),
    baselines: plan.projects.reduce((sum, project) => sum + project.baselines.length, 0),
    milestoneWrites: milestones.reduce(
      (sum, milestone) => sum + (milestone.taskKeys.length > 0 ? 1 : 0) + (milestone.verify ? 1 : 0),
      0,
    ),
    periodKpis: plan.projects.reduce((sum, project) => sum + project.periodKpis.length, 0),
    healthOverrides: plan.projects.filter((project) => project.healthOverride !== null).length,
    dependencies: plan.dependencies.length,
    handoverWrites: plan.handovers.reduce((sum, handover) => sum + 1 + handover.steps.length, 0),
    commentAssignmentWrites: plan.commentAssignments.reduce(
      (sum, assignment) => sum + 1 + assignment.transitions.length,
      0,
    ),
  };
}

/** `created` of a run that writes nothing. */
export const ZERO_SEED_CREATED = Object.freeze({
  owner: 0,
  personas: 0,
  teams: 0,
  teamMemberships: 0,
  projects: 0,
  suspensions: 0,
  tasks: 0,
  taskWrites: 0,
  updateWrites: 0,
  comments: 0,
  files: 0,
  checkins: 0,
  lifecycleChanges: 0,
  baselines: 0,
  milestoneWrites: 0,
  periodKpis: 0,
  healthOverrides: 0,
  dependencies: 0,
  handoverWrites: 0,
  commentAssignmentWrites: 0,
});
