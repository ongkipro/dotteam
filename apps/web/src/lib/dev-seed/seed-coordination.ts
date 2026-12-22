import { normalizeName } from "@dotteam/shared/contracts/common";
import { and, eq } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import { commentAssignment, handover, milestone, mutationReceipt, project, team } from "../../db/schema";
import { assignComment, transitionCommentAssignment } from "../comments/comment-assignment";
import { createHandover, transitionHandoverCommand } from "../handovers/handover-commands";
import { recordProjectHealthOverride } from "../health/health-override";
import { createBaseline } from "../milestones/baseline-commands";
import { updateMilestoneTasks, verifyMilestone } from "../milestones/milestone-commands";
import { createPeriodKpi } from "../milestones/period-kpi-commands";
import { changeProjectLifecycle } from "../projects/project-lifecycle";
import { createTaskDependency } from "../tasks/task-dependency-commands";
import { seedWibToday } from "./seed-clock";
import {
  seedCommentStepKey,
  seedCoordinationKey,
  seedCoordinationPlan,
  type SeedBaselinePlan,
  type SeedCommentAssignmentPlan,
  type SeedCoordinationPlan,
  type SeedCoordinationProjectPlan,
  type SeedHandoverPlan,
} from "./seed-coordination-dataset";
import { SEED_PROJECTS, SEED_TEAMS, type SeedTeamKey } from "./seed-dataset";
import type { SeedExecutionRun } from "./seed-execution";
import { seedAddDays, type SeedActor } from "./seed-execution-dataset";

// Batch 03 coordination part of the synthetic seed (TASK-085,
// `dev.synthetic-seed`, AC-05, AC-03, AC-04). Writes
// `seedCoordinationPlan(today)` only through the command functions the
// Worker routes call: project lifecycle, baselines, milestone task links and
// verification, period KPIs and the health override (TASK-081), handovers
// and assigned comments (TASK-082) and task dependencies (TASK-083); its
// tasks and comments go through the TASK-066 task steps of
// `SeedExecutionRun`. Each write acts as the leader or member the plan names
// over transport `cli`. It never INSERTs or UPDATEs a domain row itself; the
// SELECTs below only resolve ids, current versions and committed receipts.
//
// Idempotent like the execution part: every write carries a date-free
// Idempotency-Key (`seed.x.coord.…`) and runs only when that actor has no
// committed receipt for it, so a second run writes nothing and an
// interrupted run resumes. Every command runs at the seed's clock; the stale
// handover's offer runs at that clock minus
// `SEED_STALE_HANDOVER_OFFERED_DAYS_AGO` days (the service's `offered_at`).

export interface SeedCoordinationCreated {
  lifecycleChanges: number;
  baselines: number;
  milestoneWrites: number;
  periodKpis: number;
  healthOverrides: number;
  dependencies: number;
  handoverWrites: number;
  commentAssignmentWrites: number;
}

export interface SeedCoordinationInput {
  /** Server clock (epoch ms) of the run; decides today's WIB date. */
  now: number;
  /** User id of the owner or a persona. */
  userId(actor: SeedActor): string;
  /** The execution run that writes (or resolves) the plan's tasks and comments. */
  execution: SeedExecutionRun;
}

const MS_PER_DAY = 86_400_000;

function refused(step: string, outcome: unknown): Error {
  return new Error(`seed: ${step} was refused: ${JSON.stringify(outcome)}`);
}

interface CommandBase {
  actorId: string;
  transport: "cli";
  idempotencyKey: string;
  now: number;
}

export class SeedCoordinationRun {
  readonly created: SeedCoordinationCreated = {
    lifecycleChanges: 0,
    baselines: 0,
    milestoneWrites: 0,
    periodKpis: 0,
    healthOverrides: 0,
    dependencies: 0,
    handoverWrites: 0,
    commentAssignmentWrites: 0,
  };
  private readonly d1: D1Database;
  private readonly db: DotteamDb;
  private readonly input: SeedCoordinationInput;
  private readonly today: string;

  constructor(d1: D1Database, input: SeedCoordinationInput) {
    this.d1 = d1;
    this.db = createDb(d1);
    this.input = input;
    this.today = seedWibToday(input.now);
  }

  /** The resource id of `actor`'s committed receipt for `key`, or `null`. */
  private async storedResourceId(actor: SeedActor, key: string): Promise<string | null> {
    const [row] = await this.db
      .select({ resourceId: mutationReceipt.resourceId })
      .from(mutationReceipt)
      .where(and(eq(mutationReceipt.actorId, this.input.userId(actor)), eq(mutationReceipt.idempotencyKey, key)))
      .limit(1);
    return row?.resourceId ?? null;
  }

  /** Runs `write` as `actor` under `key` unless that receipt exists; `true` when it wrote. */
  private async once(
    actor: SeedActor,
    key: string,
    write: (base: CommandBase) => Promise<{ ok: boolean }>,
    now: number = this.input.now,
  ): Promise<boolean> {
    if ((await this.storedResourceId(actor, key)) !== null) {
      return false;
    }
    const outcome = await write({ actorId: this.input.userId(actor), transport: "cli", idempotencyKey: key, now });
    if (!outcome.ok) {
      throw refused(key, outcome);
    }
    return true;
  }

  private async projectRow(projectKey: string): Promise<{ id: string; version: number }> {
    const seedProject = SEED_PROJECTS.find((candidate) => candidate.key === projectKey);
    if (seedProject === undefined) {
      throw new Error(`seed: unknown project ${projectKey}`);
    }
    const [row] = await this.db
      .select({ id: project.id, version: project.version })
      .from(project)
      .where(eq(project.name, seedProject.name))
      .limit(1);
    if (!row) {
      throw new Error(`seed: project ${projectKey} is not created`);
    }
    return row;
  }

  private async teamId(key: SeedTeamKey): Promise<string> {
    const seedTeam = SEED_TEAMS.find((candidate) => candidate.key === key);
    if (seedTeam === undefined) {
      throw new Error(`seed: unknown team ${key}`);
    }
    const [row] = await this.db
      .select({ id: team.id })
      .from(team)
      .where(eq(team.nameNormalized, normalizeName(seedTeam.name)))
      .limit(1);
    if (!row) {
      throw new Error(`seed: team ${key} is not created`);
    }
    return row.id;
  }

  private async milestoneRow(projectId: string, name: string): Promise<{ id: string; version: number }> {
    const [row] = await this.db
      .select({ id: milestone.id, version: milestone.version })
      .from(milestone)
      .where(and(eq(milestone.projectId, projectId), eq(milestone.name, name)))
      .limit(1);
    if (!row) {
      throw new Error(`seed: milestone ${name} is not created`);
    }
    return row;
  }

  async ensurePlan(plan: SeedCoordinationPlan): Promise<void> {
    for (const projectPlan of plan.projects) {
      if (projectPlan.start) {
        await this.ensureLifecycle(projectPlan, "start", {});
      }
      const [first] = projectPlan.baselines;
      if (first !== undefined) {
        await this.ensureBaseline(projectPlan, first, 1);
      }
    }
    await this.input.execution.ensureTasks(plan.tasks);
    for (const projectPlan of plan.projects) {
      const [first, ...revisions] = projectPlan.baselines;
      if (first !== undefined) {
        await this.ensureMilestones(projectPlan, first);
      }
      for (const [index, revision] of revisions.entries()) {
        await this.ensureBaseline(projectPlan, revision, index + 2);
        await this.ensureMilestones(projectPlan, revision);
      }
      for (const [index, kpi] of projectPlan.periodKpis.entries()) {
        await this.ensurePeriodKpi(projectPlan, index, kpi);
      }
    }
    for (const dependency of plan.dependencies) {
      const successorId = this.input.execution.taskId(dependency.successorTaskKey);
      const key = seedCoordinationKey(`dependency.${dependency.successorTaskKey}`, dependency.predecessorTaskKey);
      if (
        await this.once(dependency.actor, key, async (base) =>
          createTaskDependency(this.d1, {
            ...base,
            taskId: successorId,
            bodyText: JSON.stringify({
              predecessorTaskId: this.input.execution.taskId(dependency.predecessorTaskKey),
              expectedVersion: await this.input.execution.taskVersion(successorId),
            }),
          }),
        )
      ) {
        this.created.dependencies += 1;
      }
    }
    for (const handoverPlan of plan.handovers) {
      await this.ensureHandover(handoverPlan);
    }
    const taskPlans = new Map(plan.tasks.map((taskPlan) => [taskPlan.key, taskPlan]));
    for (const assignment of plan.commentAssignments) {
      await this.ensureCommentAssignment(assignment, taskPlans);
    }
    for (const projectPlan of plan.projects) {
      if (projectPlan.healthOverride !== null) {
        await this.ensureHealthOverride(projectPlan, projectPlan.healthOverride);
      }
      if (projectPlan.pause !== null) {
        await this.ensureLifecycle(projectPlan, "pause", {
          reason: projectPlan.pause.reason,
          nextReviewDate: seedAddDays(this.today, projectPlan.pause.reviewInDays),
        });
      }
    }
  }

  private async ensureLifecycle(
    projectPlan: SeedCoordinationProjectPlan,
    action: "start" | "pause",
    extra: { reason?: string; nextReviewDate?: string },
  ): Promise<void> {
    const key = seedCoordinationKey(`project.${projectPlan.projectKey}`, action);
    const wrote = await this.once(projectPlan.leader, key, async (base) => {
      const target = await this.projectRow(projectPlan.projectKey);
      return changeProjectLifecycle(this.d1, {
        ...base,
        projectId: target.id,
        bodyText: JSON.stringify({ action, expectedVersion: target.version, ...extra }),
      });
    });
    if (wrote) {
      this.created.lifecycleChanges += 1;
    }
  }

  private async ensureBaseline(
    projectPlan: SeedCoordinationProjectPlan,
    baseline: SeedBaselinePlan,
    version: number,
  ): Promise<void> {
    const key = seedCoordinationKey(`project.${projectPlan.projectKey}`, `baseline.v${version}`);
    const wrote = await this.once(projectPlan.leader, key, async (base) => {
      const target = await this.projectRow(projectPlan.projectKey);
      return createBaseline(this.d1, {
        ...base,
        projectId: target.id,
        bodyText: JSON.stringify({
          expectedVersion: target.version,
          reason: baseline.reason,
          addMilestones: baseline.addMilestones.map((planned) => ({
            name: planned.name,
            criteria: planned.criteria,
            weight: planned.weight,
            targetDate: seedAddDays(this.today, planned.targetInDays),
          })),
        }),
      });
    });
    if (wrote) {
      this.created.baselines += 1;
    }
  }

  /** Links each milestone's tasks, then verifies the milestones the plan verifies. */
  private async ensureMilestones(projectPlan: SeedCoordinationProjectPlan, baseline: SeedBaselinePlan): Promise<void> {
    const { id: projectId } = await this.projectRow(projectPlan.projectKey);
    for (const planned of baseline.addMilestones) {
      const scope = `milestone.${projectPlan.projectKey}.${planned.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      if (planned.taskKeys.length > 0) {
        const linked = await this.once(projectPlan.leader, seedCoordinationKey(scope, "link"), async (base) => {
          const target = await this.milestoneRow(projectId, planned.name);
          return updateMilestoneTasks(this.d1, {
            ...base,
            projectId,
            milestoneId: target.id,
            bodyText: JSON.stringify({
              expectedVersion: target.version,
              add: planned.taskKeys.map((taskKey) => ({ taskId: this.input.execution.taskId(taskKey), required: true })),
            }),
          });
        });
        if (linked) {
          this.created.milestoneWrites += 1;
        }
      }
      if (planned.verify) {
        const verified = await this.once(projectPlan.leader, seedCoordinationKey(scope, "verify"), async (base) => {
          const target = await this.milestoneRow(projectId, planned.name);
          return verifyMilestone(this.d1, {
            ...base,
            projectId,
            milestoneId: target.id,
            bodyText: JSON.stringify({ expectedVersion: target.version }),
          });
        });
        if (verified) {
          this.created.milestoneWrites += 1;
        }
      }
    }
  }

  private async ensurePeriodKpi(
    projectPlan: SeedCoordinationProjectPlan,
    index: number,
    kpi: SeedCoordinationProjectPlan["periodKpis"][number],
  ): Promise<void> {
    const key = seedCoordinationKey(`project.${projectPlan.projectKey}`, `kpi.${index}`);
    const wrote = await this.once(projectPlan.leader, key, async (base) =>
      createPeriodKpi(this.d1, {
        ...base,
        projectId: (await this.projectRow(projectPlan.projectKey)).id,
        bodyText: JSON.stringify({
          name: kpi.name,
          periodStart: seedAddDays(this.today, kpi.periodStartInDays),
          periodEnd: seedAddDays(this.today, kpi.periodEndInDays),
          target: kpi.target,
          actual: kpi.actual,
          unit: kpi.unit,
          measurementSource: kpi.measurementSource,
        }),
      }),
    );
    if (wrote) {
      this.created.periodKpis += 1;
    }
  }

  private async ensureHealthOverride(
    projectPlan: SeedCoordinationProjectPlan,
    override: NonNullable<SeedCoordinationProjectPlan["healthOverride"]>,
  ): Promise<void> {
    const key = seedCoordinationKey(`project.${projectPlan.projectKey}`, "health-override");
    const wrote = await this.once(projectPlan.leader, key, async (base) => {
      const target = await this.projectRow(projectPlan.projectKey);
      return recordProjectHealthOverride(this.d1, {
        ...base,
        projectId: target.id,
        bodyText: JSON.stringify({ health: override.health, reason: override.reason, expectedVersion: target.version }),
      });
    });
    if (wrote) {
      this.created.healthOverrides += 1;
    }
  }

  private async handoverVersion(handoverId: string): Promise<number> {
    const [row] = await this.db
      .select({ version: handover.version })
      .from(handover)
      .where(eq(handover.id, handoverId))
      .limit(1);
    if (!row) {
      throw new Error(`seed: handover ${handoverId} disappeared`);
    }
    return row.version;
  }

  private async ensureHandover(plan: SeedHandoverPlan): Promise<void> {
    const createKey = seedCoordinationKey(`handover.${plan.key}`, "create");
    const created = await this.once(plan.creator, createKey, async (base) =>
      createHandover(this.d1, {
        ...base,
        projectId: (await this.projectRow(plan.projectKey)).id,
        bodyText: JSON.stringify({
          title: plan.title,
          sendingTeamId: await this.teamId(plan.sendingTeam),
          receivingTeamId: await this.teamId(plan.receivingTeam),
          deliverables: plan.deliverables,
          acceptanceCriteria: plan.acceptanceCriteria,
          pendingItems: plan.pendingItems,
          taskIds: plan.taskKeys.map((taskKey) => this.input.execution.taskId(taskKey)),
        }),
      }),
    );
    if (created) {
      this.created.handoverWrites += 1;
    }
    const handoverId = await this.storedResourceId(plan.creator, createKey);
    if (handoverId === null) {
      throw new Error(`seed: handover ${plan.key} has no receipt`);
    }
    for (const [index, step] of plan.steps.entries()) {
      const now = step.action === "offer" ? this.input.now - step.offeredDaysAgo * MS_PER_DAY : this.input.now;
      const wrote = await this.once(
        step.actor,
        seedCoordinationKey(`handover.${plan.key}`, `${index}.${step.action}`),
        async (base) =>
          transitionHandoverCommand(this.d1, {
            ...base,
            handoverId,
            action: step.action,
            bodyText: JSON.stringify({
              expectedVersion: await this.handoverVersion(handoverId),
              ...(step.action === "request_changes" ? { reason: step.reason } : {}),
            }),
          }),
        now,
      );
      if (wrote) {
        this.created.handoverWrites += 1;
      }
    }
  }

  private async ensureCommentAssignment(
    plan: SeedCommentAssignmentPlan,
    taskPlans: ReadonlyMap<string, SeedCoordinationPlan["tasks"][number]>,
  ): Promise<void> {
    const taskPlan = taskPlans.get(plan.taskKey);
    const commentStep = taskPlan?.steps.find((step) => step.kind === "comment" && step.ref === plan.commentRef);
    if (taskPlan === undefined || commentStep === undefined) {
      throw new Error(`seed: assignment ${plan.key} names no comment step`);
    }
    const commentId = await this.storedResourceId(commentStep.actor, seedCommentStepKey(taskPlan, plan.commentRef));
    if (commentId === null) {
      throw new Error(`seed: comment ${plan.commentRef} of ${plan.taskKey} is not created`);
    }
    const assigned = await this.once(plan.assigner, seedCoordinationKey(`assignment.${plan.key}`, "assign"), (base) =>
      assignComment(this.d1, {
        ...base,
        commentId,
        bodyText: JSON.stringify({ assigneeUserId: this.input.userId(plan.assignee) }),
      }),
    );
    if (assigned) {
      this.created.commentAssignmentWrites += 1;
    }
    for (const [index, transition] of plan.transitions.entries()) {
      const wrote = await this.once(
        transition.actor,
        seedCoordinationKey(`assignment.${plan.key}`, `${index}.${transition.action}`),
        async (base) => {
          const [row] = await this.db
            .select({ version: commentAssignment.version })
            .from(commentAssignment)
            .where(eq(commentAssignment.commentId, commentId))
            .limit(1);
          return transitionCommentAssignment(this.d1, {
            ...base,
            commentId,
            action: transition.action,
            bodyText: JSON.stringify({ expectedVersion: row?.version ?? 1 }),
          });
        },
      );
      if (wrote) {
        this.created.commentAssignmentWrites += 1;
      }
    }
  }
}

/** Writes (or completes) the coordination plan for the WIB day of `input.now`. */
export async function ensureSeedCoordination(
  d1: D1Database,
  input: SeedCoordinationInput,
): Promise<SeedCoordinationCreated> {
  const run = new SeedCoordinationRun(d1, input);
  await run.ensurePlan(seedCoordinationPlan(seedWibToday(input.now)));
  return run.created;
}
