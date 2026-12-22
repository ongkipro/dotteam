import { describe, expect, it } from "vitest";
import { seedCoordinationPlan } from "../../src/lib/dev-seed/seed-coordination-dataset";
import { SEED_PERSONAS, SEED_PROJECTS, SEED_SUSPENDED_PERSONA_KEY } from "../../src/lib/dev-seed/seed-dataset";
import {
  SEED_LONG_TASK_TITLE,
  SEED_NEEDS_REASSIGNMENT_TASK_KEY,
  SEED_STAFF_REVIEWER_TASK_KEY,
  seedAddDays,
  seedCheckinKey,
  seedExecutionPlan,
  seedTaskCreateKey,
  seedTaskStepKey,
  seedUpdateKey,
  type SeedExecutionPlan,
  type SeedTaskPlan,
  type SeedTaskStatus,
} from "../../src/lib/dev-seed/seed-execution-dataset";
import { seedWibToday } from "../../src/lib/dev-seed/seed-clock";

// TASK-066 execution dataset contract (AC-03, DEC-006): the plan's shape, the
// statuses its steps reach, WIB-relative dates, the seed's WIB day at the
// 17:00Z rollover (`seed-clock.ts`) and date-free Idempotency-Keys.

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const TODAY = "2027-03-10";

/** Same transition table as `packages/shared` `transitionTask`. */
const TRANSITIONS: Record<SeedTaskStatus, readonly SeedTaskStatus[]> = {
  backlog: ["ready", "canceled"],
  ready: ["in_progress", "canceled"],
  in_progress: ["in_review", "canceled"],
  in_review: ["in_progress", "done", "canceled"],
  done: ["in_progress"],
  canceled: [],
};

function allTasks(plan: SeedExecutionPlan): SeedTaskPlan[] {
  return [...plan.beforeSuspension, ...plan.tasks];
}

/** Every Idempotency-Key the plan sends. */
function allKeys(plan: SeedExecutionPlan): string[] {
  const keys = allTasks(plan).flatMap((taskPlan) => [
    seedTaskCreateKey(taskPlan.key),
    ...taskPlan.steps.flatMap((step, index) => {
      const key = seedTaskStepKey(taskPlan.key, index, step.kind);
      return step.kind === "fileEvidence" ? [key, `${key}.upload`] : [key];
    }),
  ]);
  for (const update of plan.updates) {
    keys.push(seedUpdateKey(update.key, "create"), seedUpdateKey(update.key, "post"));
    if (update.amendedSummary !== null) {
      keys.push(seedUpdateKey(update.key, "amend"));
    }
    keys.push(...update.comments.map((comment) => seedUpdateKey(update.key, `comment.${comment.ref}`)));
  }
  keys.push(seedCheckinKey(plan.checkin.persona));
  return keys;
}

/** Status after the transition steps, and whether the task passed through `done` and back. */
function simulate(taskPlan: SeedTaskPlan): { status: SeedTaskStatus; reopened: boolean } {
  let status: SeedTaskStatus = "backlog";
  let reopened = false;
  for (const step of taskPlan.steps) {
    if (step.kind !== "transition") {
      continue;
    }
    expect(TRANSITIONS[status], `${taskPlan.key} ${status} → ${step.to}`).toContain(step.to);
    if (status === "done" && step.to === "in_progress") {
      reopened = true;
    }
    if (step.to === "canceled" || (status === "done" && step.to === "in_progress")) {
      expect(step.reason, taskPlan.key).toBeTruthy();
    }
    status = step.to;
  }
  return { status, reopened };
}

describe("seed execution plan", () => {
  const plan = seedExecutionPlan(TODAY);
  const tasks = allTasks(plan);

  it("has at least 120 tasks on known projects, at least 40 on each of three", () => {
    expect(tasks.length).toBeGreaterThanOrEqual(120);
    const projectKeys = new Set(SEED_PROJECTS.map((seedProject) => seedProject.key));
    expect(tasks.every((taskPlan) => projectKeys.has(taskPlan.projectKey))).toBe(true);
    const perProject = new Map<string, number>();
    for (const taskPlan of tasks) {
      perProject.set(taskPlan.projectKey, (perProject.get(taskPlan.projectKey) ?? 0) + 1);
    }
    expect([...perProject.values()].filter((count) => count >= 40)).toHaveLength(3);
    expect(new Set(tasks.map((taskPlan) => taskPlan.key)).size).toBe(tasks.length);
  });

  it("reaches every status and priority through allowed transitions", () => {
    for (const taskPlan of tasks) {
      expect(simulate(taskPlan), taskPlan.key).toEqual({
        status: taskPlan.finalStatus,
        reopened: taskPlan.reopened,
      });
    }
    expect(new Set(tasks.map((taskPlan) => taskPlan.finalStatus))).toEqual(
      new Set(["backlog", "ready", "in_progress", "in_review", "done", "canceled"]),
    );
    expect(new Set(tasks.map((taskPlan) => taskPlan.priority))).toEqual(new Set([0, 1, 2, 3]));
    expect(tasks.some((taskPlan) => taskPlan.reopened)).toBe(true);
  });

  it("dates tasks relative to today: overdue, due today, undated; follow-ups never in the past", () => {
    const open = tasks.filter((taskPlan) => taskPlan.finalStatus !== "done" && taskPlan.finalStatus !== "canceled");
    expect(open.some((taskPlan) => taskPlan.dueDate !== null && taskPlan.dueDate < TODAY)).toBe(true);
    expect(open.some((taskPlan) => taskPlan.dueDate === TODAY)).toBe(true);
    expect(tasks.some((taskPlan) => taskPlan.dueDate === null)).toBe(true);
    for (const taskPlan of tasks) {
      if (taskPlan.startDate !== null && taskPlan.dueDate !== null) {
        expect(taskPlan.startDate <= taskPlan.dueDate, taskPlan.key).toBe(true);
      }
    }
    const blockers = tasks.flatMap((taskPlan) => taskPlan.steps).filter((step) => step.kind === "raiseBlocker");
    expect(blockers.every((step) => step.followUpInDays >= 0)).toBe(true);
    expect(blockers.some((step) => step.required && !step.critical)).toBe(true);
    expect(blockers.some((step) => step.critical)).toBe(true);
  });

  it("has a 200-character title and the special tasks", () => {
    expect(SEED_LONG_TASK_TITLE).toHaveLength(200);
    expect(tasks.filter((taskPlan) => taskPlan.title === SEED_LONG_TASK_TITLE)).toHaveLength(1);
    expect(tasks.every((taskPlan) => taskPlan.title.length <= 200)).toBe(true);

    const reviewed = tasks.find((taskPlan) => taskPlan.key === SEED_STAFF_REVIEWER_TASK_KEY);
    expect(reviewed?.finalStatus).toBe("in_review");
    const reviewerStep = reviewed?.steps.find((step) => step.kind === "setReviewer");
    const reviewer = SEED_PERSONAS.find((persona) => reviewerStep?.kind === "setReviewer" && persona.key === reviewerStep.reviewer);
    expect(reviewer?.role).toBe("staff");

    expect(plan.beforeSuspension.map((taskPlan) => [taskPlan.key, taskPlan.assignee])).toEqual([
      [SEED_NEEDS_REASSIGNMENT_TASK_KEY, SEED_SUSPENDED_PERSONA_KEY],
    ]);
  });

  it("never lets the suspended persona act, be mentioned, or own a blocker after the suspension", () => {
    for (const taskPlan of plan.tasks) {
      expect(taskPlan.creator).not.toBe(SEED_SUSPENDED_PERSONA_KEY);
      expect(taskPlan.assignee).not.toBe(SEED_SUSPENDED_PERSONA_KEY);
      for (const step of taskPlan.steps) {
        expect(step.actor).not.toBe(SEED_SUSPENDED_PERSONA_KEY);
        if (step.kind === "comment") {
          expect(step.mentions).not.toContain(SEED_SUSPENDED_PERSONA_KEY);
        }
        if (step.kind === "raiseBlocker") {
          expect(step.owner).not.toBe(SEED_SUSPENDED_PERSONA_KEY);
        }
      }
    }
    expect(plan.checkin.persona).not.toBe(SEED_SUSPENDED_PERSONA_KEY);
  });

  it("has URL and file evidence with one withdrawal, replies, mentions, two updates (one amended)", () => {
    const steps = tasks.flatMap((taskPlan) => taskPlan.steps);
    expect(steps.some((step) => step.kind === "urlEvidence")).toBe(true);
    expect(steps.filter((step) => step.kind === "fileEvidence")).toHaveLength(1);
    expect(steps.filter((step) => step.kind === "withdrawEvidence")).toHaveLength(1);
    expect(steps.some((step) => step.kind === "comment" && step.replyToRef !== undefined)).toBe(true);
    // The TASK-085 Design personas are mentioned by the coordination plan's comments.
    const coordinationSteps = seedCoordinationPlan(TODAY).tasks.flatMap((taskPlan) => taskPlan.steps);
    const mentioned = new Set(
      [...steps, ...coordinationSteps].flatMap((step) => (step.kind === "comment" ? step.mentions : [])),
    );
    for (const persona of SEED_PERSONAS.filter((candidate) => candidate.status === "active")) {
      expect(mentioned.has(persona.key), persona.key).toBe(true);
    }
    expect(plan.updates).toHaveLength(2);
    expect(plan.updates.filter((update) => update.amendedSummary !== null)).toHaveLength(1);
    const taskKeys = new Map(tasks.map((taskPlan) => [taskPlan.key, taskPlan]));
    for (const update of plan.updates) {
      expect(update.completedTaskKeys.length).toBeGreaterThan(0);
      for (const key of update.completedTaskKeys) {
        expect(taskKeys.get(key)?.projectKey).toBe(update.projectKey);
      }
    }
  });

  it("sends valid, unique Idempotency-Keys that do not depend on the date", () => {
    const keys = allKeys(plan);
    expect(keys.every((key) => IDEMPOTENCY_KEY_PATTERN.test(key))).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
    expect(allKeys(seedExecutionPlan(seedAddDays(TODAY, 40)))).toEqual(keys);
  });

  it("adds calendar days across month and year ends", () => {
    expect(seedAddDays("2027-01-31", 1)).toBe("2027-02-01");
    expect(seedAddDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(seedAddDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(seedAddDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("builds the plan for the WIB day: 16:59:59Z is still 2027-03-10, 17:00:00Z is 2027-03-11", () => {
    const before = seedWibToday(Date.parse("2027-03-10T16:59:59Z"));
    const after = seedWibToday(Date.parse("2027-03-10T17:00:00Z"));
    expect(before).toBe("2027-03-10");
    expect(after).toBe("2027-03-11");
    expect(seedWibToday(Date.parse("2027-03-11T16:59:59Z"))).toBe("2027-03-11");

    // The plan's dates move with that day: the Ops Director task is due in 3 days.
    expect(seedExecutionPlan(before).beforeSuspension[0]?.dueDate).toBe("2027-03-13");
    expect(seedExecutionPlan(after).beforeSuspension[0]?.dueDate).toBe("2027-03-14");
    const dueToday = (day: string) =>
      seedExecutionPlan(day).tasks.filter((taskPlan) => taskPlan.dueDate === day).map((taskPlan) => taskPlan.key);
    expect(dueToday(after)).toEqual(dueToday(before));
    expect(dueToday(before).length).toBeGreaterThan(0);
  });
});
