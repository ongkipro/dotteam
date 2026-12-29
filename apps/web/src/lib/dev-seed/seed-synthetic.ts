import { normalizeName } from "@dotteam/shared/contracts/common";
import { and, eq } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import { invitation, member, mutationReceipt, project, team, teamMembership, user } from "../../db/schema";
import {
  bootstrapOwner,
  isAllowedPasswordLength,
  normalizeAuthEmail,
  normalizeAuthName,
} from "../auth/bootstrap-owner";
import {
  acceptInvitation,
  authorizeInvitationGrant,
  createInvitation,
  revokeInvitation,
} from "../auth/invitation";
import { findMemberTarget } from "../offboarding/member-admin-read";
import { suspendMember } from "../offboarding/member-commands";
import { readModuleSettings } from "../modules/module-registry";
import { switchModule } from "../modules/module-switch";
import { createProject } from "../projects/project-create";
import { addTeamMember, createTeam } from "../teams/team-commands";
import {
  SeedClientJourneyRun,
  isSeededBeforeClientJourney,
  type SeedClientJourneyCreated,
  type SeedShareUrl,
} from "./seed-client-journey";
import {
  SEED_CLIENT_ARCHIVED_PROJECT,
  SEED_CLIENT_FINITE_PLAN,
  seedFiniteFirstBaselinePlan,
} from "./seed-client-journey-dataset";
import { SeedCoordinationRun, ensureSeedCoordination, type SeedCoordinationCreated } from "./seed-coordination";
import { seedCoordinationPlan } from "./seed-coordination-dataset";
import { SEED_COUNTS_SQL, type SeedTableCounts } from "./seed-counts";
import { SeedExecutionRun, type SeedExecutionCreated } from "./seed-execution";
import { SEED_NEEDS_REASSIGNMENT_TASK_KEY, seedExecutionPlan, seedTaskCreateKey } from "./seed-execution-dataset";
import {
  SEED_LATEST_DRAFT_PROJECT_KEY,
  SEED_OWNER,
  SEED_PERSONAS,
  SEED_PROJECTS,
  SEED_SUSPENDED_PERSONA_KEY,
  SEED_SUSPENSION_REASON,
  SEED_TEAMS,
  type SeedAccountableOwner,
  type SeedPersona,
  type SeedPersonaKey,
  type SeedProject,
  type SeedTeamKey,
} from "./seed-dataset";

// Synthetic local workspace seed (TASK-041, TASK-066, `dev.synthetic-seed`,
// AC-01, AC-03, DEC-006, DEC-030). Writes the `seed-dataset.ts` workspace only
// through the Batch 01 services, acting as the bootstrapped `owner` over
// transport `cli`: TASK-007 owner bootstrap (only when no owner exists),
// TASK-008 invitation create and accept (and revoke of a stale pending
// invitation), TASK-040 team create and member add, TASK-039 project create
// and TASK-051 suspension; the TASK-137 module switch goes first. Then `seed-execution.ts` writes the
// `seed-execution-dataset.ts` daily-execution data through the Batch 02
// services, acting as each persona over `cli`; the task assigned to the Ops
// Director is written before the suspension, so it needs reassignment. Then
// `seed-coordination.ts` writes the TASK-085 Batch 03 coordination plan
// (lifecycle, baselines, milestones, KPIs, health override, dependencies,
// handovers, assigned comments) through the TASK-081/082/083 services, and
// `seed-client-journey.ts` writes the TASK-107 Batch 04 client journeys
// (drafts, publications, share links, one archived project) through the
// TASK-100/101 services; the finite project's first publication goes between
// its first baseline and the revision. The share URLs of the links this run
// created are returned once, in `shareUrls`, and never logged here. Last,
// the dedicated `draft` project is created, so it is the most recently
// updated project (the Batch 01 directory specs read a `Draft` first row).
// It never INSERTs or UPDATEs a domain or identity row itself; the SELECTs
// below only decide which service call is still missing.
//
// Idempotent: every step looks up its result first and calls the service only
// when it is missing, with a deterministic Idempotency-Key, so a second run
// writes nothing and an interrupted run resumes. It refuses before any write
// when a member other than the owner and the seed personas exists, so it
// never mixes synthetic rows into a workspace with other people.

export interface SeedSyntheticInput {
  /** Password of every persona (and of the owner when the seed bootstraps one). */
  password: string;
}

export interface SeedSyntheticDeps {
  /** Better Auth password hasher (`better-auth/crypto` or `ctx.password.hash`). */
  hashPassword(password: string): Promise<string>;
  /**
   * Private R2 bucket for the one file evidence upload. Only `workerd` can
   * run the upload's streaming write; without it the file evidence is skipped.
   */
  files?: R2Bucket;
  /** Server clock (epoch ms) that decides today's WIB date; defaults to `Date.now()`. */
  now?: number;
}

/** Rows the Batch 01 part created. */
export interface SeedWorkspaceCreated {
  owner: number;
  /** Optional modules switched on. */
  modules: number;
  personas: number;
  teams: number;
  teamMemberships: number;
  projects: number;
  suspensions: number;
}

export type SeedCreated = SeedWorkspaceCreated &
  SeedExecutionCreated &
  SeedCoordinationCreated &
  SeedClientJourneyCreated;

export type SeedSyntheticResult =
  | {
      ok: true;
      ownerUserId: string;
      created: SeedCreated;
      counts: SeedTableCounts;
      /** `/p/<token>` URLs of the links this run created; empty on a second run. Secret: show them once, never log them. */
      shareUrls: readonly SeedShareUrl[];
    }
  | { ok: false; reason: "PASSWORD_INVALID" | "OWNER_NOT_ACTIVE" }
  /**
   * The Ops Director was suspended before this seed assigned their task (a pre-TASK-066 state), or
   * the finite client project was revised before its first publication (a pre-TASK-107 state).
   */
  | { ok: false; reason: "NEEDS_FRESH_STATE" }
  | { ok: false; reason: "UNEXPECTED_MEMBERS"; unexpectedCount: number };

export async function countSeedTables(d1: D1Database): Promise<SeedTableCounts> {
  const row = await d1.prepare(SEED_COUNTS_SQL).first<SeedTableCounts>();
  if (row === null) {
    throw new Error("seed: table counts returned no row");
  }
  return row;
}

interface UserRow {
  userId: string;
  email: string;
  role: string | null;
  status: string | null;
}

async function listUsers(db: DotteamDb): Promise<UserRow[]> {
  return db
    .select({ userId: user.id, email: user.email, role: member.role, status: member.status })
    .from(user)
    .leftJoin(member, eq(member.userId, user.id));
}

/**
 * A user is expected when it is the `owner`, or a seed persona with its role
 * and a status the seed can produce (an active persona, or the persona the
 * seed suspends, active or suspended). Anything else is someone else's data.
 */
function isExpectedUser(row: UserRow, personasByEmail: ReadonlyMap<string, SeedPersona>): boolean {
  if (row.role === "owner") {
    return true;
  }
  const persona = personasByEmail.get(row.email);
  if (persona === undefined || row.role !== persona.role) {
    return false;
  }
  return row.status === "active" || (row.status === "suspended" && persona.status === "suspended");
}

/**
 * Whether the owner committed the task the seed assigns to the Ops Director
 * before suspending them (same `(actor, key)` receipt `SeedExecutionRun` reads).
 */
async function hasNeedsReassignmentTask(db: DotteamDb, ownerUserId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: mutationReceipt.id })
    .from(mutationReceipt)
    .where(
      and(
        eq(mutationReceipt.actorId, ownerUserId),
        eq(mutationReceipt.idempotencyKey, seedTaskCreateKey(SEED_NEEDS_REASSIGNMENT_TASK_KEY)),
      ),
    )
    .limit(1);
  return row !== undefined;
}

function refused(step: string, outcome: unknown): Error {
  return new Error(`seed: ${step} was refused: ${JSON.stringify(outcome)}`);
}

class SeedRun {
  readonly created: SeedWorkspaceCreated = {
    owner: 0,
    modules: 0,
    personas: 0,
    teams: 0,
    teamMemberships: 0,
    projects: 0,
    suspensions: 0,
  };
  private readonly teamIds = new Map<SeedTeamKey, string>();
  private readonly personaUserIds = new Map<SeedPersonaKey, string>();
  private readonly d1: D1Database;
  private readonly db: DotteamDb;
  private readonly ownerUserId: string;
  private readonly password: string;
  private readonly deps: SeedSyntheticDeps;

  constructor(d1: D1Database, ownerUserId: string, password: string, deps: SeedSyntheticDeps) {
    this.d1 = d1;
    this.db = createDb(d1);
    this.ownerUserId = ownerUserId;
    this.password = password;
    this.deps = deps;
  }

  private command(idempotencyKey: string, body: unknown) {
    return {
      actorId: this.ownerUserId,
      transport: "cli" as const,
      idempotencyKey,
      bodyText: JSON.stringify(body),
    };
  }

  /**
   * TASK-137 module switch, as the `owner`. Only a module nobody has switched
   * yet (off at version 1), so a later run never undoes a choice.
   */
  async ensureModules(): Promise<void> {
    const modules = await readModuleSettings(this.d1, this.ownerUserId);
    if (modules === null) {
      throw new Error("seed: the module settings are closed to the owner");
    }
    for (const { id, enabled, version } of modules) {
      if (enabled || version > 1) {
        continue;
      }
      const outcome = await switchModule(this.d1, {
        ...this.command(`seed.module.${id}`, { enabled: true, expectedVersion: version }),
        moduleId: id,
      });
      if (!outcome.ok) {
        throw refused(`module ${id} switch`, outcome);
      }
      this.created.modules += 1;
    }
  }

  async ensureTeams(): Promise<void> {
    for (const seedTeam of SEED_TEAMS) {
      const [existing] = await this.db
        .select({ id: team.id })
        .from(team)
        .where(eq(team.nameNormalized, normalizeName(seedTeam.name)))
        .limit(1);
      if (existing) {
        this.teamIds.set(seedTeam.key, existing.id);
        continue;
      }
      const outcome = await createTeam(
        this.d1,
        this.command(`seed.team.${seedTeam.key}`, { name: seedTeam.name }),
      );
      if (!outcome.ok) {
        throw refused(`team ${seedTeam.key} create`, outcome);
      }
      this.teamIds.set(seedTeam.key, outcome.team.id);
      this.created.teams += 1;
    }
  }

  /** TASK-008 invitation create (revoking a stale pending one first) and accept. */
  private async invite(persona: SeedPersona): Promise<string> {
    const email = normalizeAuthEmail(persona.email);
    const name = normalizeAuthName(persona.name);
    if (email === null || name === null) {
      throw new Error(`seed: persona ${persona.key} has an invalid email or name`);
    }
    const owner = await findMemberTarget(this.db, this.ownerUserId);
    const grant = authorizeInvitationGrant(owner, persona.role);
    if (!grant.ok) {
      throw refused(`invitation grant for ${persona.key}`, grant);
    }
    const input = { inviterUserId: this.ownerUserId, email, role: grant.role, transport: "cli" as const };
    let created = await createInvitation(this.d1, input);
    if (!created.ok && created.reason === "INVITATION_PENDING") {
      // An interrupted run left a pending invitation whose token is gone.
      const pending = await this.db
        .select({ id: invitation.id })
        .from(invitation)
        .where(and(eq(invitation.email, email), eq(invitation.status, "pending")));
      for (const { id } of pending) {
        const revoked = await revokeInvitation(this.d1, {
          actorUserId: this.ownerUserId,
          invitationId: id,
          transport: "cli",
        });
        if (!revoked.ok) {
          throw refused(`stale invitation revoke for ${persona.key}`, revoked);
        }
      }
      created = await createInvitation(this.d1, input);
    }
    if (!created.ok) {
      throw refused(`invitation create for ${persona.key}`, created);
    }
    const accepted = await acceptInvitation(
      this.d1,
      { token: created.token, name, password: this.password },
      this.deps,
    );
    if (!accepted.ok || accepted.role !== persona.role) {
      throw refused(`invitation accept for ${persona.key}`, accepted);
    }
    return accepted.userId;
  }

  async ensurePersonas(): Promise<void> {
    for (const persona of SEED_PERSONAS) {
      const [existing] = await this.db
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, persona.email))
        .limit(1);
      if (existing) {
        this.personaUserIds.set(persona.key, existing.id);
        continue;
      }
      this.personaUserIds.set(persona.key, await this.invite(persona));
      this.created.personas += 1;
    }
  }

  private teamId(key: SeedTeamKey): string {
    const id = this.teamIds.get(key);
    if (id === undefined) {
      throw new Error(`seed: team ${key} is not resolved`);
    }
    return id;
  }

  userId(key: SeedAccountableOwner): string {
    if (key === "owner") {
      return this.ownerUserId;
    }
    const id = this.personaUserIds.get(key);
    if (id === undefined) {
      throw new Error(`seed: persona ${key} is not resolved`);
    }
    return id;
  }

  async ensureTeamMemberships(): Promise<void> {
    for (const persona of SEED_PERSONAS) {
      const userId = this.userId(persona.key);
      for (const teamKey of persona.teams) {
        const teamId = this.teamId(teamKey);
        const [existing] = await this.db
          .select({ userId: teamMembership.userId })
          .from(teamMembership)
          .where(and(eq(teamMembership.teamId, teamId), eq(teamMembership.userId, userId)))
          .limit(1);
        if (existing) {
          continue;
        }
        const [current] = await this.db
          .select({ version: team.version })
          .from(team)
          .where(eq(team.id, teamId))
          .limit(1);
        if (!current) {
          throw new Error(`seed: team ${teamKey} disappeared`);
        }
        const outcome = await addTeamMember(this.d1, {
          ...this.command(`seed.team-member.${teamKey}.${persona.key}.v${current.version}`, {
            userId,
            expectedVersion: current.version,
          }),
          teamId,
        });
        if (!outcome.ok) {
          throw refused(`team ${teamKey} member add for ${persona.key}`, outcome);
        }
        this.created.teamMemberships += 1;
      }
    }
  }

  /**
   * Every seed project but the dedicated latest `draft` one
   * ({@link ensureLatestDraftProject}), and the one the client-journey seed archives.
   */
  async ensureProjects(): Promise<void> {
    for (const seedProject of SEED_PROJECTS) {
      if (seedProject.key !== SEED_LATEST_DRAFT_PROJECT_KEY) {
        await this.ensureProject(seedProject);
      }
    }
    await this.ensureProject(SEED_CLIENT_ARCHIVED_PROJECT);
  }

  /**
   * The dedicated `draft` project, created after every other write and in a
   * later second of the D1 clock than the newest project change, so it sorts
   * first by `updated_at` (second precision) in the project directory.
   */
  async ensureLatestDraftProject(): Promise<void> {
    const seedProject = SEED_PROJECTS.find((candidate) => candidate.key === SEED_LATEST_DRAFT_PROJECT_KEY);
    if (seedProject === undefined) {
      throw new Error("seed: the dedicated draft project is missing from the dataset");
    }
    const [existing] = await this.db
      .select({ id: project.id })
      .from(project)
      .where(eq(project.name, seedProject.name))
      .limit(1);
    if (existing) {
      return;
    }
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const clock = await this.d1
        .prepare(
          `SELECT strftime('%Y-%m-%dT%H:%M:%SZ', 'now') AS "now", (SELECT MAX("updated_at") FROM "project") AS "latest"`,
        )
        .first<{ now: string; latest: string | null }>();
      if (clock === null || clock.latest === null || clock.now > clock.latest) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await this.ensureProject(seedProject);
  }

  private async ensureProject(seedProject: SeedProject): Promise<void> {
    const [existing] = await this.db
      .select({ id: project.id })
      .from(project)
      .where(eq(project.name, seedProject.name))
      .limit(1);
    if (existing) {
      return;
    }
    const outcome = await createProject(
      this.d1,
      this.command(`seed.project.${seedProject.key}`, {
        name: seedProject.name,
        brief: seedProject.brief,
        teamIds: seedProject.teams.map((key) => this.teamId(key)),
        ownerUserId: this.userId(seedProject.owner),
        startDate: seedProject.startDate,
        targetDate: seedProject.targetDate,
        reportingMode: seedProject.reportingMode,
        requiresOwnerApproval: seedProject.requiresOwnerApproval,
      }),
    );
    if (!outcome.ok) {
      throw refused(`project ${seedProject.key} create`, outcome);
    }
    this.created.projects += 1;
  }

  /** TASK-051 suspension: flags every open project the persona owns `needs_owner`. */
  async ensureSuspension(): Promise<void> {
    const userId = this.userId(SEED_SUSPENDED_PERSONA_KEY);
    const target = await findMemberTarget(this.db, userId);
    if (target === null) {
      throw new Error(`seed: persona ${SEED_SUSPENDED_PERSONA_KEY} has no membership`);
    }
    if (target.status === "suspended") {
      return;
    }
    const outcome = await suspendMember(this.d1, {
      ...this.command(`seed.suspend.${SEED_SUSPENDED_PERSONA_KEY}.v${target.version}`, {
        reason: SEED_SUSPENSION_REASON,
        expectedVersion: target.version,
      }),
      userId,
    });
    if (!outcome.ok) {
      throw refused(`suspension of ${SEED_SUSPENDED_PERSONA_KEY}`, outcome);
    }
    this.created.suspensions += 1;
  }
}

/**
 * Seeds (or completes) the synthetic workspace on `d1`. Refusals are decided
 * before the first write; a service refusal after that throws, and a re-run
 * resumes from the rows already written.
 */
export async function seedSyntheticWorkspace(
  d1: D1Database,
  input: SeedSyntheticInput,
  deps: SeedSyntheticDeps,
): Promise<SeedSyntheticResult> {
  if (!isAllowedPasswordLength(input.password)) {
    return { ok: false, reason: "PASSWORD_INVALID" };
  }
  const db = createDb(d1);
  const personasByEmail = new Map(SEED_PERSONAS.map((persona) => [persona.email, persona]));
  const users = await listUsers(db);
  const unexpectedCount = users.filter((row) => !isExpectedUser(row, personasByEmail)).length;
  if (unexpectedCount > 0) {
    return { ok: false, reason: "UNEXPECTED_MEMBERS", unexpectedCount };
  }

  const owner = users.find((row) => row.role === "owner");
  const suspendedPersona = SEED_PERSONAS.find((persona) => persona.key === SEED_SUSPENDED_PERSONA_KEY);
  const suspendedRow = users.find((row) => row.email === suspendedPersona?.email);
  if (
    suspendedRow?.status === "suspended" &&
    (owner === undefined || !(await hasNeedsReassignmentTask(db, owner.userId)))
  ) {
    return { ok: false, reason: "NEEDS_FRESH_STATE" };
  }
  const clientLeader = SEED_PERSONAS.find((persona) => persona.key === SEED_CLIENT_FINITE_PLAN.leader);
  const clientLeaderRow = users.find((row) => row.email === clientLeader?.email);
  if (clientLeaderRow !== undefined && (await isSeededBeforeClientJourney(db, clientLeaderRow.userId))) {
    return { ok: false, reason: "NEEDS_FRESH_STATE" };
  }
  const now = deps.now ?? Date.now();

  let ownerUserId: string;
  let ownerCreated = 0;
  if (owner === undefined) {
    const bootstrapped = await bootstrapOwner(
      d1,
      { email: SEED_OWNER.email, name: SEED_OWNER.name, password: input.password },
      deps,
    );
    if (!bootstrapped.ok) {
      throw refused("owner bootstrap", bootstrapped);
    }
    ownerUserId = bootstrapped.userId;
    ownerCreated = 1;
  } else if (owner.status !== "active") {
    return { ok: false, reason: "OWNER_NOT_ACTIVE" };
  } else {
    ownerUserId = owner.userId;
  }

  const run = new SeedRun(d1, ownerUserId, input.password, deps);
  await run.ensureModules();
  await run.ensureTeams();
  await run.ensurePersonas();
  await run.ensureTeamMemberships();
  await run.ensureProjects();

  const execution = await SeedExecutionRun.open(d1, {
    now,
    userId: (actor) => run.userId(actor),
    files: deps.files,
  });
  const plan = seedExecutionPlan(execution.wibToday);
  await execution.ensureTasks(plan.beforeSuspension);
  await run.ensureSuspension();
  await execution.ensurePlan(plan);
  const coordinationInput = { now, userId: (actor: SeedAccountableOwner) => run.userId(actor), execution };
  const clientJourney = new SeedClientJourneyRun(d1, {
    now,
    userId: (actor) => run.userId(actor),
    hasFileEvidence: deps.files !== undefined,
  });
  const firstBaseline = new SeedCoordinationRun(d1, coordinationInput);
  await firstBaseline.ensurePlan(seedFiniteFirstBaselinePlan(seedCoordinationPlan(execution.wibToday)));
  await clientJourney.ensureFiniteFirstVersion();
  const coordination = await ensureSeedCoordination(d1, coordinationInput);
  await clientJourney.ensurePlans();
  await run.ensureLatestDraftProject();

  return {
    ok: true,
    ownerUserId,
    created: {
      ...run.created,
      ...execution.created,
      ...coordination,
      lifecycleChanges: firstBaseline.created.lifecycleChanges + coordination.lifecycleChanges,
      baselines: firstBaseline.created.baselines + coordination.baselines,
      milestoneWrites: firstBaseline.created.milestoneWrites + coordination.milestoneWrites,
      ...clientJourney.created,
      owner: ownerCreated,
    },
    counts: await countSeedTables(d1),
    shareUrls: clientJourney.shareUrls,
  };
}
