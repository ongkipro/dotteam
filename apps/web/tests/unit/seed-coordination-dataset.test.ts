import {
  HANDOVER_ESCALATION_WORKING_HOURS,
  computeProjectHealth,
  computeWeightedMilestonePct,
  epochMsToInstant,
  workingHoursBetween,
  type HealthMilestone,
  type HealthTask,
} from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import {
  SEED_COORDINATION_KEY_PREFIX,
  SEED_STALE_HANDOVER_KEY,
  SEED_STALE_HANDOVER_OFFERED_DAYS_AGO,
  seedCommentStepKey,
  seedCoordinationKey,
  seedCoordinationPlan,
  type SeedCoordinationPlan,
  type SeedCoordinationProjectPlan,
} from "../../src/lib/dev-seed/seed-coordination-dataset";
import {
  SEED_KPI_RETAINER_PROJECT_KEY,
  SEED_OFF_TRACK_PROJECT_KEY,
  SEED_ON_HOLD_PROJECT_KEY,
  SEED_OVERRIDE_PROJECT_KEY,
  SEED_PERSONAS,
  SEED_PROJECTS,
  SEED_SHARED_LAUNCH_PROJECT_KEY,
  SEED_SHARED_REVISED_PROJECT_KEY,
  SEED_STRATEGIC_PROJECT_KEY,
  type SeedProject,
} from "../../src/lib/dev-seed/seed-dataset";
import {
  SEED_EXECUTION_KEY_PREFIX,
  seedAddDays,
  seedExecutionPlan,
  seedTaskCreateKey,
  seedTaskStepKey,
} from "../../src/lib/dev-seed/seed-execution-dataset";
import type { SeedActor } from "../../src/lib/dev-seed/seed-execution-dataset";

// TASK-085 coordination dataset contract (AC-05, AC-03, AC-04): the plan's
// progress, health, dependency, handover and assigned-comment states hold
// for the seed clock's WIB day, independent of the weekday, and every
// actor may act on its project (DEC-020).

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const MS_PER_DAY = 86_400_000;
/** Wednesday 2027-01-13 10:00 WIB, and every day of the following week. */
const WEEK_OF_CLOCKS = Array.from({ length: 7 }, (_, day) => Date.parse("2027-01-13T03:00:00Z") + day * MS_PER_DAY);
const TODAY = "2027-01-13";

function projectPlan(plan: SeedCoordinationPlan, key: string): SeedCoordinationProjectPlan {
  const found = plan.projects.find((candidate) => candidate.projectKey === key);
  if (found === undefined) {
    throw new Error(`no plan for ${key}`);
  }
  return found;
}

function seedProject(key: string): SeedProject {
  const found = SEED_PROJECTS.find((candidate) => candidate.key === key);
  if (found === undefined) {
    throw new Error(`no seed project ${key}`);
  }
  return found;
}

function personaTeams(actor: SeedActor): readonly string[] | "owner" {
  if (actor === "owner") {
    return "owner";
  }
  return SEED_PERSONAS.find((persona) => persona.key === actor)?.teams ?? [];
}

function seesProject(actor: SeedActor, projectKey: string): boolean {
  const teams = personaTeams(actor);
  const target = seedProject(projectKey);
  return teams === "owner" || target.owner === actor || target.teams.some((key) => teams.includes(key));
}

function isLeaderOf(actor: SeedActor, projectKey: string): boolean {
  const persona = SEED_PERSONAS.find((candidate) => candidate.key === actor);
  return actor === "owner" || (persona !== undefined && persona.role !== "staff" && seesProject(actor, projectKey));
}

/** Progress of the project's latest baseline (every milestone of every version, none excluded). */
function latestProgress(project: SeedCoordinationProjectPlan) {
  const milestones = project.baselines.flatMap((baseline) => baseline.addMilestones);
  return computeWeightedMilestonePct(
    milestones.map((milestone) => ({
      id: milestone.name,
      name: milestone.name,
      weight: milestone.weight,
      verified_fraction: milestone.verify ? 1 : 0,
    })),
  );
}

/** Computed health of a project plan at `now`, from its milestones and the final status of each linked task. */
function plannedHealth(plan: SeedCoordinationPlan, project: SeedCoordinationProjectPlan, now: number) {
  const today = TODAY;
  const statusOf = new Map(plan.tasks.map((task) => [task.key, task.finalStatus]));
  const milestones: HealthMilestone[] = [];
  const tasks: HealthTask[] = [];
  for (const milestone of project.baselines.flatMap((baseline) => baseline.addMilestones)) {
    milestones.push({
      id: milestone.name,
      name: milestone.name,
      state: milestone.verify ? "verified" : "active",
      target_date: seedAddDays(today, milestone.targetInDays),
    });
    for (const taskKey of milestone.taskKeys) {
      const status = statusOf.get(taskKey);
      if (status === undefined) {
        throw new Error(`unknown task ${taskKey}`);
      }
      tasks.push({ milestone_id: milestone.name, required: true, status });
    }
  }
  return computeProjectHealth({
    now: epochMsToInstant(now),
    milestones,
    tasks,
    blockers: [],
    update_cadence: { cadence_days: 7, last_update_at: epochMsToInstant(now) },
  }).health;
}

describe("seed coordination dataset", () => {
  const plan = seedCoordinationPlan(TODAY);

  it("keeps a date-free plan shape and valid, unique Idempotency-Keys inside the execution prefix", () => {
    expect(SEED_COORDINATION_KEY_PREFIX.startsWith(SEED_EXECUTION_KEY_PREFIX)).toBe(true);
    const other = seedCoordinationPlan(seedAddDays(TODAY, 40));
    expect(other.tasks.map((task) => task.key)).toEqual(plan.tasks.map((task) => task.key));
    expect(other.handovers.map((handover) => handover.key)).toEqual(plan.handovers.map((handover) => handover.key));

    const executionKeys = new Set(seedExecutionPlan(TODAY).tasks.map((task) => task.key));
    const keys: string[] = [];
    for (const task of plan.tasks) {
      expect(executionKeys.has(task.key), task.key).toBe(false);
      keys.push(seedTaskCreateKey(task.key), ...task.steps.map((step, index) => seedTaskStepKey(task.key, index, step.kind)));
    }
    for (const handover of plan.handovers) {
      keys.push(seedCoordinationKey(`handover.${handover.key}`, "create"));
      keys.push(...handover.steps.map((step, index) => seedCoordinationKey(`handover.${handover.key}`, `${index}.${step.action}`)));
    }
    for (const assignment of plan.commentAssignments) {
      keys.push(seedCoordinationKey(`assignment.${assignment.key}`, "assign"));
    }
    for (const project of plan.projects) {
      keys.push(seedCoordinationKey(`project.${project.projectKey}`, "baseline.v1"));
    }
    for (const key of keys) {
      expect(key, key).toMatch(IDEMPOTENCY_KEY_PATTERN);
      expect(key, key).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    }
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("revises a shared Delivery+Design project from v1 20/30/50 (50 %) to v2 +25 (40 %) with a reason", () => {
    const launch = projectPlan(plan, SEED_SHARED_LAUNCH_PROJECT_KEY);
    expect(seedProject(SEED_SHARED_LAUNCH_PROJECT_KEY).teams).toEqual(["delivery", "design"]);
    expect(launch.baselines).toHaveLength(1);
    expect(launch.baselines[0]?.addMilestones.map((milestone) => milestone.weight)).toEqual([20, 30, 50]);
    expect(latestProgress(launch)).toMatchObject({ kind: "known", weighted_milestone_pct: 50 });

    const revised = projectPlan(plan, SEED_SHARED_REVISED_PROJECT_KEY);
    expect(seedProject(SEED_SHARED_REVISED_PROJECT_KEY).teams).toEqual(["delivery", "design"]);
    const [v1, v2] = revised.baselines;
    expect(v1?.reason).toBeNull();
    expect(v1?.addMilestones.map((milestone) => [milestone.weight, milestone.verify])).toEqual([
      [20, true],
      [30, true],
      [50, false],
    ]);
    expect(v2?.reason).toEqual(expect.stringMatching(/\S/));
    expect(v2?.addMilestones.map((milestone) => milestone.weight)).toEqual([25]);
    expect(latestProgress(revised)).toMatchObject({ kind: "known", weighted_milestone_pct: 40 });
  });

  it("starts every coordination project but the dedicated draft, holds one and gives the retainer a null KPI", () => {
    for (const project of plan.projects) {
      expect(project.start, project.projectKey).toBe(true);
      expect(isLeaderOf(project.leader, project.projectKey), project.projectKey).toBe(true);
    }
    expect(plan.projects.filter((project) => project.pause !== null).map((project) => project.projectKey)).toEqual([
      SEED_ON_HOLD_PROJECT_KEY,
    ]);
    expect(projectPlan(plan, SEED_ON_HOLD_PROJECT_KEY).pause?.reviewInDays).toBeGreaterThan(0);
    expect(seedProject(SEED_STRATEGIC_PROJECT_KEY).requiresOwnerApproval).toBe(true);
    expect(projectPlan(plan, SEED_STRATEGIC_PROJECT_KEY).baselines).toHaveLength(1);

    const retainer = projectPlan(plan, SEED_KPI_RETAINER_PROJECT_KEY);
    expect(seedProject(SEED_KPI_RETAINER_PROJECT_KEY).reportingMode).toBe("retainer");
    expect(retainer.baselines).toEqual([]);
    expect(retainer.periodKpis.map((kpi) => kpi.actual === null)).toEqual([false, true]);
  });

  it("computes On track, At risk and Off track on the seed day, and the CTO overrides a computed At risk", () => {
    for (const now of [Date.parse("2027-01-13T03:00:00Z"), Date.parse("2027-01-13T16:59:00Z")]) {
      expect(plannedHealth(plan, projectPlan(plan, SEED_SHARED_LAUNCH_PROJECT_KEY), now)).toBe("on_track");
      expect(plannedHealth(plan, projectPlan(plan, SEED_STRATEGIC_PROJECT_KEY), now)).toBe("on_track");
      expect(plannedHealth(plan, projectPlan(plan, SEED_SHARED_REVISED_PROJECT_KEY), now)).toBe("at_risk");
      expect(plannedHealth(plan, projectPlan(plan, SEED_OFF_TRACK_PROJECT_KEY), now)).toBe("off_track");
      expect(plannedHealth(plan, projectPlan(plan, SEED_OVERRIDE_PROJECT_KEY), now)).toBe("at_risk");
    }
    const overridden = plan.projects.filter((project) => project.healthOverride !== null);
    expect(overridden.map((project) => project.projectKey)).toEqual([SEED_OVERRIDE_PROJECT_KEY]);
    const [override] = overridden;
    expect(SEED_PERSONAS.find((persona) => persona.key === override?.leader)?.role).toBe("cto");
    expect(override?.healthOverride?.health).toBe("on_track");
  });

  it("links a done → done dependency to a verified milestone and keeps an incomplete predecessor", () => {
    const statusOf = new Map(plan.tasks.map((task) => [task.key, task.finalStatus]));
    const verifiedTaskKeys = new Set(
      plan.projects.flatMap((project) =>
        project.baselines.flatMap((baseline) =>
          baseline.addMilestones.filter((milestone) => milestone.verify).flatMap((milestone) => milestone.taskKeys),
        ),
      ),
    );
    const doneToDone = plan.dependencies.filter(
      (link) => statusOf.get(link.predecessorTaskKey) === "done" && statusOf.get(link.successorTaskKey) === "done",
    );
    expect(doneToDone.some((link) => verifiedTaskKeys.has(link.successorTaskKey))).toBe(true);
    expect(
      plan.dependencies.some((link) => !["done", "canceled"].includes(statusOf.get(link.predecessorTaskKey) ?? "done")),
    ).toBe(true);
    const projectOf = new Map(plan.tasks.map((task) => [task.key, task.projectKey]));
    for (const link of plan.dependencies) {
      const projectKey = projectOf.get(link.successorTaskKey) ?? "";
      expect(projectOf.get(link.predecessorTaskKey)).toBe(projectKey);
      expect(isLeaderOf(link.actor, projectKey)).toBe(true);
    }
  });

  it("has offered, changes-requested, acknowledged and > 24 WIB working-hour handovers from Delivery to Design", () => {
    expect(plan.handovers.map((handover) => handover.finalStatus).toSorted()).toEqual(
      ["acknowledged", "changes_requested", "offered", "offered"],
    );
    const stale = plan.handovers.find((handover) => handover.key === SEED_STALE_HANDOVER_KEY);
    expect(stale?.finalStatus).toBe("offered");
    expect(stale?.steps).toEqual([expect.objectContaining({ action: "offer", offeredDaysAgo: SEED_STALE_HANDOVER_OFFERED_DAYS_AGO })]);
    // Whatever the weekday and hour of the seed's clock, the stale offer is past the threshold.
    for (const now of WEEK_OF_CLOCKS) {
      const offeredAt = epochMsToInstant(now - SEED_STALE_HANDOVER_OFFERED_DAYS_AGO * MS_PER_DAY);
      expect(workingHoursBetween(offeredAt, epochMsToInstant(now))).toBeGreaterThan(HANDOVER_ESCALATION_WORKING_HOURS);
    }
    for (const handover of plan.handovers) {
      const project = seedProject(handover.projectKey);
      expect(project.teams).toEqual(expect.arrayContaining([handover.sendingTeam, handover.receivingTeam]));
      expect(seesProject(handover.creator, handover.projectKey)).toBe(true);
      const fresh = handover.steps.filter((step) => step.action !== "offer" || step.offeredDaysAgo === 0);
      expect(fresh.length + (handover.key === SEED_STALE_HANDOVER_KEY ? 1 : 0)).toBe(handover.steps.length);
      for (const step of handover.steps) {
        // Offer by a sending leader; the receiver actions by a receiving leader.
        const team = step.action === "offer" ? handover.sendingTeam : handover.receivingTeam;
        const teams = personaTeams(step.actor);
        expect(teams === "owner" || teams.includes(team), `${handover.key} ${step.action}`).toBe(true);
        expect(isLeaderOf(step.actor, handover.projectKey)).toBe(true);
      }
    }
  });

  it("assigns three top-level task comments to eligible members: open, acknowledged and resolved", () => {
    expect(plan.commentAssignments.map((assignment) => assignment.finalStatus).toSorted()).toEqual(
      ["acknowledged", "open", "resolved"],
    );
    const taskPlans = new Map(plan.tasks.map((task) => [task.key, task]));
    for (const assignment of plan.commentAssignments) {
      const task = taskPlans.get(assignment.taskKey);
      expect(task, assignment.key).toBeDefined();
      if (task === undefined) {
        continue;
      }
      expect(seedCommentStepKey(task, assignment.commentRef)).toMatch(IDEMPOTENCY_KEY_PATTERN);
      const comment = task.steps.find((step) => step.kind === "comment" && step.ref === assignment.commentRef);
      expect(comment?.kind === "comment" && comment.replyToRef === undefined).toBe(true);
      expect(seesProject(assignment.assigner, task.projectKey)).toBe(true);
      expect(seesProject(assignment.assignee, task.projectKey)).toBe(true);
      for (const transition of assignment.transitions) {
        expect([assignment.assignee, assignment.assigner].includes(transition.actor) || isLeaderOf(transition.actor, task.projectKey)).toBe(true);
      }
    }
  });

  it("writes every task on a coordination project, assigned to a member who sees it", () => {
    const coordinationKeys = new Set(plan.projects.map((project) => project.projectKey));
    for (const task of plan.tasks) {
      expect(coordinationKeys.has(task.projectKey), task.key).toBe(true);
      expect(isLeaderOf(task.creator, task.projectKey), task.key).toBe(true);
      expect(task.assignee === null || seesProject(task.assignee, task.projectKey), task.key).toBe(true);
    }
  });
});
