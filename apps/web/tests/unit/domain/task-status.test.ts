import {
  allowedTaskTransitions,
  isReadyEvidence,
  isTaskBlocked,
  isTaskOverdue,
  transitionTask,
  wouldCreateDependencyCycle,
  type Blocker,
  type TaskEvidence,
  type TaskStatus,
  type TaskTransitionSubject,
} from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import { fixtureActors } from "../../helpers/domain-fixture";

const { owner, director, cto, teamAMember, teamBMember } = fixtureActors;

const task = (status: TaskStatus, overrides: Partial<TaskTransitionSubject> = {}): TaskTransitionSubject => ({
  status,
  assignee_id: teamAMember.id,
  reviewer_id: null,
  ...overrides,
});

const validatedFile: TaskEvidence = { kind: "file_revision", file_revision_id: "fr_1", validation_state: "validated" };
const openRequiredBlocker: Blocker = {
  id: "blk_1",
  required: true,
  critical: false,
  opened_at: "2026-12-10T02:00:00Z",
  resolved_at: null,
};
const resolvedBlocker: Blocker = { ...openRequiredBlocker, id: "blk_2", resolved_at: "2026-12-11T02:00:00Z" };

describe("domain.task-status transition table (spec 02 §Execution and state)", () => {
  it("allows exactly the canonical transitions", () => {
    expect(allowedTaskTransitions("backlog")).toEqual(["ready", "canceled"]);
    expect(allowedTaskTransitions("ready")).toEqual(["in_progress", "canceled"]);
    expect(allowedTaskTransitions("in_progress")).toEqual(["in_review", "canceled"]);
    expect(allowedTaskTransitions("in_review")).toEqual(["in_progress", "done", "canceled"]);
    expect(allowedTaskTransitions("done")).toEqual(["in_progress"]);
    expect(allowedTaskTransitions("canceled")).toEqual([]);
  });

  it("rejects transitions outside the table, including leaving Canceled", () => {
    for (const [from, to] of [
      ["backlog", "in_progress"],
      ["ready", "done"],
      ["in_progress", "done"],
      ["done", "canceled"],
      ["canceled", "backlog"],
      ["canceled", "in_progress"],
    ] as const) {
      expect(transitionTask({ task: task(from), to, actor: owner, reason: "r" })).toMatchObject({
        ok: false,
        error: { code: "TRANSITION_REJECTED" },
      });
    }
  });
});

describe("Backlog → Ready", () => {
  it("needs a leader and one accountable assignee", () => {
    expect(transitionTask({ task: task("backlog"), to: "ready", actor: director })).toMatchObject({ ok: true, value: { status: "ready" } });
    expect(transitionTask({ task: task("backlog"), to: "ready", actor: teamAMember })).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(transitionTask({ task: task("backlog", { assignee_id: null }), to: "ready", actor: director })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
  });
});

describe("Ready → In progress", () => {
  it("the assignee or a leader starts work; another Staff member cannot", () => {
    expect(transitionTask({ task: task("ready"), to: "in_progress", actor: teamAMember })).toMatchObject({ ok: true });
    expect(transitionTask({ task: task("ready"), to: "in_progress", actor: cto })).toMatchObject({ ok: true });
    expect(transitionTask({ task: task("ready"), to: "in_progress", actor: teamBMember })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });
});

describe("In progress → In review evidence gate (DEC-022)", () => {
  it("fails without evidence and with only non-ready evidence", () => {
    const notReady: TaskEvidence[] = [
      { kind: "file_revision", file_revision_id: "fr_pending", validation_state: "pending" },
      { kind: "file_revision", file_revision_id: "fr_failed", validation_state: "failed" },
      { kind: "external_url", url: "not a url" },
      { kind: "checklist", checklist_id: "cl_1", required: true, completed: false },
      { kind: "checklist", checklist_id: "cl_2", required: false, completed: true },
    ];
    for (const evidence of [[], notReady]) {
      expect(transitionTask({ task: task("in_progress"), to: "in_review", actor: teamAMember, evidence })).toMatchObject({
        ok: false,
        error: { code: "TRANSITION_REJECTED" },
      });
    }
  });

  it("passes with at least 1 ready evidence item of any accepted kind", () => {
    const ready: TaskEvidence[] = [
      validatedFile,
      { kind: "external_url", url: "https://example.test/pull/1" },
      { kind: "checklist", checklist_id: "cl_1", required: true, completed: true },
    ];
    for (const item of ready) {
      expect(isReadyEvidence(item)).toBe(true);
      expect(transitionTask({ task: task("in_progress"), to: "in_review", actor: teamAMember, evidence: [item] })).toMatchObject({
        ok: true,
        value: { status: "in_review", transition: "submit_for_review" },
      });
    }
  });
});

describe("In review → Done reviewer sign-off (DEC-022)", () => {
  const accept = { to: "done" as const, criteria_satisfied: true, blockers: [] as Blocker[] };

  it("Staff cannot self-transition to Done", () => {
    expect(transitionTask({ task: task("in_review"), actor: teamAMember, ...accept })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    // Even when designated as reviewer of their own task.
    expect(
      transitionTask({ task: task("in_review", { reviewer_id: teamAMember.id }), actor: teamAMember, ...accept }),
    ).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  });

  it("Director, CTO, owner or the designated reviewer may sign off", () => {
    for (const actor of [director, cto, owner]) {
      expect(transitionTask({ task: task("in_review"), actor, ...accept })).toMatchObject({ ok: true, value: { status: "done" } });
    }
    expect(
      transitionTask({ task: task("in_review", { reviewer_id: teamBMember.id }), actor: teamBMember, ...accept }),
    ).toMatchObject({ ok: true, value: { status: "done" } });
  });

  it("an open required blocker refuses Done while the status is retained", () => {
    const result = transitionTask({ task: task("in_review"), actor: director, ...accept, blockers: [openRequiredBlocker] });
    expect(result).toMatchObject({ ok: false, error: { code: "TRANSITION_REJECTED" } });
    expect(isTaskBlocked("in_review", [openRequiredBlocker])).toBe(true);
    // A resolved or non-required blocker does not block Done.
    const nonRequired: Blocker = { ...openRequiredBlocker, id: "blk_opt", required: false };
    expect(transitionTask({ task: task("in_review"), actor: director, ...accept, blockers: [resolvedBlocker, nonRequired] })).toMatchObject({
      ok: true,
    });
  });

  it("a critical blocker is always required", () => {
    const critical: Blocker = { ...openRequiredBlocker, required: false, critical: true };
    expect(transitionTask({ task: task("in_review"), actor: director, ...accept, blockers: [critical] })).toMatchObject({ ok: false });
  });

  it("requires satisfied acceptance criteria", () => {
    expect(transitionTask({ task: task("in_review"), actor: director, to: "done", blockers: [] })).toMatchObject({
      ok: false,
      error: { code: "TRANSITION_REJECTED" },
    });
  });
});

describe("Request changes, reopen and cancel", () => {
  it("Request Changes returns to In progress on the same assignee", () => {
    const result = transitionTask({ task: task("in_review"), to: "in_progress", actor: cto, reason: "Fix spacing" });
    expect(result).toMatchObject({
      ok: true,
      value: { status: "in_progress", assignee_id: teamAMember.id, transition: "request_changes" },
    });
    expect(transitionTask({ task: task("in_review"), to: "in_progress", actor: teamAMember })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });

  it("reopening Done requires an authorized actor and a recorded reason", () => {
    expect(transitionTask({ task: task("done"), to: "in_progress", actor: director, reason: "Regression found" })).toMatchObject({
      ok: true,
      value: { transition: "reopen", reason: "Regression found" },
    });
    expect(transitionTask({ task: task("done"), to: "in_progress", actor: director, reason: " " })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(transitionTask({ task: task("done"), to: "in_progress", actor: teamAMember, reason: "x" })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });

  it("cancel from every non-terminal status requires a reason", () => {
    for (const from of ["backlog", "ready", "in_progress", "in_review"] as const) {
      expect(transitionTask({ task: task(from), to: "canceled", actor: owner, reason: "Duplicate" })).toMatchObject({
        ok: true,
        value: { status: "canceled", reason: "Duplicate" },
      });
      expect(transitionTask({ task: task(from), to: "canceled", actor: owner })).toMatchObject({
        ok: false,
        error: { code: "VALIDATION_FAILED" },
      });
    }
  });
});

describe("Blocked flag is orthogonal", () => {
  it("applies on non-terminal statuses only and never changes status", () => {
    for (const status of ["backlog", "ready", "in_progress", "in_review"] as const) {
      expect(isTaskBlocked(status, [openRequiredBlocker])).toBe(true);
      expect(isTaskBlocked(status, [resolvedBlocker])).toBe(false);
    }
    expect(isTaskBlocked("done", [openRequiredBlocker])).toBe(false);
    expect(isTaskBlocked("canceled", [openRequiredBlocker])).toBe(false);
  });
});

describe("dependencies and overdue", () => {
  it("rejects a dependency cycle, including self-dependency and edits closing a loop", () => {
    const edges = [
      { predecessor_id: "a", successor_id: "b" },
      { predecessor_id: "b", successor_id: "c" },
    ];
    expect(wouldCreateDependencyCycle(edges, { predecessor_id: "c", successor_id: "a" })).toBe(true);
    expect(wouldCreateDependencyCycle(edges, { predecessor_id: "a", successor_id: "a" })).toBe(true);
    expect(wouldCreateDependencyCycle(edges, { predecessor_id: "a", successor_id: "c" })).toBe(false);
  });

  it("overdue excludes done, canceled and undated work (WIB calendar dates)", () => {
    expect(isTaskOverdue({ status: "in_progress", due_date: "2026-12-18" }, "2026-12-19")).toBe(true);
    expect(isTaskOverdue({ status: "in_progress", due_date: "2026-12-19" }, "2026-12-19")).toBe(false);
    expect(isTaskOverdue({ status: "done", due_date: "2026-12-01" }, "2026-12-19")).toBe(false);
    expect(isTaskOverdue({ status: "canceled", due_date: "2026-12-01" }, "2026-12-19")).toBe(false);
    expect(isTaskOverdue({ status: "ready", due_date: null }, "2026-12-19")).toBe(false);
  });
});
