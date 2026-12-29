import * as contract from "@dotteam/shared/contracts/workflow-runs";
import { describe, expect, it } from "vitest";
import * as f from "../helpers/process-contract-fixture";

// TASK-195: workflow runs. The states and commands of Register C as the answer
// may show them; the domain rules themselves are TASK-134.

const VERSION = { expectedVersion: 1 };
const detail = (value: object) => f.accepts(contract.workflowRunDetailSchema, value);
const stepOk = (value: object) => f.accepts(contract.workflowRunStepSchema, value);
const STEP_STATUSES = contract.WORKFLOW_RUN_STEP_STATUSES;
const RUN_STATUSES = contract.WORKFLOW_RUN_STATUSES;

describe("frozen names and limits", () => {
  it("keeps every enum, limit and reason", () => {
    expect(RUN_STATUSES).toEqual(["active", "paused", "completed", "failed", "canceled"]);
    expect(STEP_STATUSES).toEqual(["pending", "active", "in_review", "completed", "skipped", "failed", "superseded"]);
    expect(contract.WORKFLOW_RUN_CURRENT_STEP_STATUSES).toEqual(["active", "in_review", "failed"]);
    expect(contract.WORKFLOW_RUN_EVIDENCE_KINDS).toEqual(["file_revision", "external_url"]);
    expect(contract.WORKFLOW_RUN_LIST_STATES).toEqual(["open", "closed", "all"]);
    const limits = Object.fromEntries(Object.entries(contract).filter(([, value]) => typeof value === "number"));
    expect(limits).toEqual({
      WORKFLOW_RUN_NAME_MAX_LENGTH: 120,
      WORKFLOW_RUN_REASON_MAX_LENGTH: 500,
      WORKFLOW_RUN_EVIDENCE_LABEL_MAX_LENGTH: 200,
      WORKFLOW_RUN_EVIDENCE_MAX: 20,
      WORKFLOW_RUN_MIGRATED_STEPS_MAX: 49,
    });
    const reasons = {
      projectClosed: "PROJECT_CLOSED",
      runNotActive: "RUN_NOT_ACTIVE",
      stepNotCurrent: "STEP_NOT_CURRENT",
      stepActionNotAllowed: "STEP_ACTION_NOT_ALLOWED",
      stepProofMissing: "STEP_PROOF_MISSING",
      stepChecklistOpen: "STEP_CHECKLIST_OPEN",
      migrationNothingLeft: "MIGRATION_NOTHING_LEFT",
      migrationTooLarge: "MIGRATION_TOO_LARGE",
    };
    expect(contract.WORKFLOW_RUN_REJECTION_REASONS).toEqual(reasons);
    expect(contract.WORKFLOW_RUN_BLOCKED_REASONS).toEqual({ ...reasons, submittedByReader: "STEP_SUBMITTED_BY_READER" });
    expect(contract.WORKFLOW_RUN_EVENT_KINDS).toEqual([
      "run_started", "run_renamed", "run_owner_changed", "run_paused", "run_resumed", "run_canceled", "run_migrated",
      "step_checks_changed", "step_evidence_added", "step_evidence_withdrawn", "step_completed", "step_submitted",
      "step_approved", "step_returned", "step_failed", "step_retried", "step_skipped", "step_person_changed",
    ]);
    expect(contract.WORKFLOW_RUN_REASON_EVENT_KINDS).toEqual([
      "run_paused", "run_canceled", "run_migrated", "step_returned", "step_failed", "step_skipped",
    ]);
  });
});

describe("one step", () => {
  /** Actions a step can offer in each status; only the one in review has approval. */
  const POSSIBLE: Record<f.StepStatus, readonly string[]> = {
    pending: ["changePerson"],
    active: ["complete", "fail", "skip", "changePerson", "check", "addEvidence", "withdrawEvidence"],
    in_review: ["approve", "return", "changePerson"],
    completed: [],
    skipped: [],
    failed: ["retry", "changePerson"],
    superseded: [],
  };

  it.each(STEP_STATUSES)("offers in the status %s only the actions it can take", (status) => {
    for (const action of f.STEP_ACTIONS) {
      const value = f.runStep(status, { approverRoles: status === "in_review" ? ["cto"] : [], allowedActions: f.stepActions(action) });
      expect(stepOk(value), action).toBe(POSSIBLE[status].includes(action));
    }
  });

  it("is in review only with approval", () => {
    expect(stepOk(f.runStep("in_review", { approverRoles: ["director"] }))).toBe(true);
    expect(stepOk(f.runStep("in_review", { approverRoles: [] }))).toBe(false);
  });

  it("is submitted with approval and completed without", () => {
    const active = (approverRoles: string[], action: "complete" | "submit") =>
      stepOk(f.runStep("active", { approverRoles, allowedActions: f.stepActions(action) }));
    expect(active([], "complete")).toBe(true);
    expect(active([], "submit")).toBe(false);
    expect(active(["cto"], "complete")).toBe(false);
    expect(active(["cto"], "submit")).toBe(true);
  });

  it("gives a blocked action one of the known reasons and an allowed one none", () => {
    const action = (allowed: boolean, reason: string | null) => f.accepts(contract.workflowRunActionSchema, { allowed, reason });
    for (const reason of Object.values(contract.WORKFLOW_RUN_BLOCKED_REASONS)) {
      expect(action(false, reason), reason).toBe(true);
      expect(action(true, reason), reason).toBe(false);
    }
    expect(action(false, "FORBIDDEN")).toBe(false);
    expect(action(false, "")).toBe(false);
  });

  const without = (status: f.StepStatus, change: object) => stepOk(f.runStep(status, change));
  it.each(STEP_STATUSES)("has in the status %s the stamps that belong to it", (status) => {
    const finished = { finishedBy: f.person, finishedAt: f.AT };
    const unfinished = { finishedBy: null, finishedAt: null };
    const ended = status === "completed" || status === "skipped";
    expect(without(status, finished)).toBe(ended || status === "failed" || status === "superseded");
    expect(without(status, unfinished)).toBe(!ended);
    expect(without(status, { skipReason: status === "skipped" ? null : "Not needed" })).toBe(false);
    expect(without(status, { activatedAt: null })).toBe(!["active", "in_review", "failed"].includes(status));
    expect(without(status, { activatedAt: f.AT })).toBe(status !== "pending");
    expect(without(status, { dueOn: "2026-12-29" })).toBe(status !== "pending");
    expect(without(status, { submittedBy: null, submittedAt: null })).toBe(status !== "in_review");
    expect(without(status, { approvedBy: f.person })).toBe(status === "completed");
    expect(without(status, { needsReassignment: true })).toBe(["pending", "active", "in_review", "failed"].includes(status));
    expect(without(status, { setAside: true })).toBe(ended || status === "superseded");
    expect(without(status, { setAside: false })).toBe(status !== "superseded");
  });

  it("has a person and a time together or neither", () => {
    expect(without("active", { submittedBy: f.person })).toBe(false);
    expect(without("active", { submittedAt: f.AT })).toBe(false);
    expect(without("active", { submittedBy: f.person, submittedAt: f.AT })).toBe(true);
    expect(without("completed", { finishedBy: null })).toBe(false);
    expect(without("failed", { finishedAt: null })).toBe(false);
    expect(without("failed", { finishedBy: null })).toBe(false);
  });

  it("was approved only where approval is asked", () => {
    expect(without("completed", { approverRoles: [], approvedBy: f.person })).toBe(false);
  });

  it("shows proof with exactly its own value and only a web address as link", () => {
    const proof = (value: object) => f.accepts(contract.workflowRunEvidenceSchema, { ...f.evidence, ...value });
    const url = "https://example.test/x";
    expect(proof({ kind: "file_revision", file: f.file, url })).toBe(false);
    expect(proof({ kind: "external_url", url, file: f.file })).toBe(false);
    expect(proof({ kind: "file_revision", url })).toBe(false);
    expect(proof({ kind: "external_url", url: "javascript:alert(1)" })).toBe(false);
    expect(proof({ kind: "checklist", url })).toBe(false);
    expect(proof({ kind: "external_url", url, attempt: 0 })).toBe(false);
  });
});

describe("state of a run", () => {
  const RUN_POSSIBLE: Record<f.RunStatus, readonly string[]> = {
    active: ["rename", "changeOwner", "pause", "cancel", "migrate"],
    paused: ["rename", "changeOwner", "resume", "cancel"],
    failed: ["rename", "changeOwner", "cancel"],
    completed: [],
    canceled: [],
  };
  it.each(RUN_STATUSES)("offers in the status %s only the run actions it can take", (status) => {
    for (const action of f.RUN_ACTIONS) {
      expect(detail(f.run(status, { allowedActions: f.runActions(action) })), action).toBe(RUN_POSSIBLE[status].includes(action));
    }
  });

  it.each<[f.RunStatus, f.StepStatus, string[]]>([
    ["active", "active", ["complete", "fail", "skip", "changePerson", "check", "addEvidence", "withdrawEvidence"]],
    ["active", "in_review", ["approve", "return", "changePerson"]],
    ["paused", "active", ["changePerson"]],
    ["paused", "in_review", ["changePerson"]],
    ["failed", "failed", ["retry", "changePerson"]],
    ["canceled", "active", []],
    ["canceled", "in_review", []],
    ["canceled", "failed", []],
  ])("offers in the status %s only the actions a step that is %s can take then", (status, step, possible) => {
    for (const action of f.STEP_ACTIONS) {
      const steps = [f.runStep(step, { approverRoles: step === "in_review" ? ["cto"] : [], allowedActions: f.stepActions(action) })];
      expect(detail(f.run(status, { steps })), action).toBe(possible.includes(action));
    }
  });

  it("offers nothing in a closed project, which only the run of a project can be in", () => {
    const closed = { projectClosed: true };
    expect(detail(f.run("active", closed))).toBe(true);
    expect(detail(f.run("active", { ...closed, allowedActions: f.runActions("rename") }))).toBe(false);
    expect(detail(f.run("active", { ...closed, steps: [f.runStep("active", { allowedActions: f.stepActions("changePerson") })] }))).toBe(false);
    for (const scope of [f.teamScope, f.organizationScope]) {
      expect(detail(f.run("active", { scope }))).toBe(true);
      expect(detail(f.run("active", { ...closed, scope }))).toBe(false);
    }
  });

  it.each<[f.RunStatus, f.StepStatus[]]>([
    ["active", ["active", "in_review"]],
    ["paused", ["active", "in_review"]],
    ["failed", ["failed"]],
    ["completed", ["completed", "skipped"]],
    ["canceled", ["pending", "active", "in_review", "completed", "skipped", "failed"]],
  ])("has in the status %s a current step that fits it", (status, fitting) => {
    for (const step of STEP_STATUSES.filter((value) => value !== "superseded")) {
      expect(detail(f.run(status, { steps: [f.runStep(step)] })), step).toBe(fitting.includes(step));
    }
  });

  it("has one current step at most and counts only the steps of its version", () => {
    const steps = [f.runStep("active"), f.runStep("superseded"), f.runStep("completed", { setAside: true, stepKey: "old" }), f.runStep("pending", { position: 2, stepKey: "step-2" })];
    expect(detail(f.run("active", { steps, stepCount: 2 }))).toBe(true);
    expect(detail(f.run("active", { steps, stepCount: 4 }))).toBe(false);
    expect(detail(f.run("active", { steps: [f.runStep("active"), f.runStep("in_review", { stepKey: "step-2" })], stepCount: 2 }))).toBe(false);
    expect(detail(f.run("canceled", { steps: [f.runStep("active"), f.runStep("failed", { stepKey: "step-2" })], stepCount: 2 }))).toBe(false);
  });

  it("shares a step key only with superseded rows, as many as its moves left behind", () => {
    const later = f.runStep("pending", { position: 2, stepKey: "step-2" });
    const left = [f.runStep("superseded"), f.runStep("superseded"), f.runStep("superseded", { stepKey: "step-2" })];
    expect(detail(f.run("active", { steps: [...left, f.runStep("active"), later], stepCount: 2 }))).toBe(true);
    expect(detail(f.run("active", { steps: [f.runStep("active"), { ...later, stepKey: "step-1" }], stepCount: 2 }))).toBe(false);
    const finished = f.runStep("completed", { setAside: true });
    expect(detail(f.run("active", { steps: [finished, f.runStep("active")] }))).toBe(false);
  });

  it("is completed only when no step is left, on whatever place", () => {
    const done = f.runStep("completed");
    const second = (status: f.StepStatus) => f.runStep(status, { position: 2, stepKey: "step-2" });
    expect(detail(f.run("completed", { steps: [done, second("skipped")], stepCount: 2 }))).toBe(true);
    for (const status of ["pending", "active", "in_review", "failed"] as const) {
      expect(detail(f.run("completed", { steps: [done, second(status)], stepCount: 2 })), status).toBe(false);
    }
  });

  it("holds back a later step as well as the current one", () => {
    const steps = (current: f.StepStatus, ...allowed: "changePerson"[]) => [
      f.runStep(current),
      f.runStep("pending", { position: 2, stepKey: "step-2", allowedActions: f.stepActions(...allowed) }),
    ];
    for (const [run, current, possible] of [["active", "active", true], ["paused", "active", true], ["failed", "failed", true], ["canceled", "active", false]] as const) {
      expect(detail(f.run(run, { steps: steps(current), stepCount: 2 })), run).toBe(true);
      expect(detail(f.run(run, { steps: steps(current, "changePerson"), stepCount: 2 })), run).toBe(possible);
    }
    const closed = { projectClosed: true, stepCount: 2 };
    expect(detail(f.run("active", { ...closed, steps: steps("active") }))).toBe(true);
    expect(detail(f.run("active", { ...closed, steps: steps("active", "changePerson") }))).toBe(false);
  });

  it.each(RUN_STATUSES)("has in the status %s the times that belong to it", (status) => {
    const ended = status === "completed" || status === "canceled";
    expect(detail(f.run(status, { pausedAt: status === "paused" ? null : f.AT }))).toBe(false);
    expect(detail(f.run(status, { finishedAt: ended ? null : f.AT }))).toBe(false);
  });

  it("names a newer version only above its own and to readers of the template, and moves only to one", () => {
    const hidden = { id: null, name: "Onboarding", version: 1 };
    expect(detail(f.run("active", { newerVersion: 1 }))).toBe(false);
    expect(detail(f.run("active", { newerVersion: 2, workflow: hidden }))).toBe(false);
    expect(detail(f.run("active", { newerVersion: null, workflow: hidden }))).toBe(true);
    expect(detail(f.run("active", { newerVersion: null, allowedActions: f.runActions("migrate") }))).toBe(false);
  });
});

describe("a run in the list", () => {
  const item = (change: object) => f.accepts(contract.workflowRunListItemSchema, { ...f.runItem, ...change });
  const step = (status: string, change: object = {}) => ({ ...f.currentStep, status, ...change });

  it("has a current step that fits its status", () => {
    const fits = (status: string, currentStep: object | null) => item({ status, currentStep, overdue: false });
    for (const status of ["active", "paused"]) {
      expect(fits(status, step("active"))).toBe(true);
      expect(fits(status, step("in_review"))).toBe(true);
      expect(fits(status, step("failed"))).toBe(false);
      expect(fits(status, null)).toBe(false);
    }
    expect(fits("failed", step("failed"))).toBe(true);
    expect(fits("failed", step("active"))).toBe(false);
    expect(fits("failed", null)).toBe(false);
    expect(fits("completed", null)).toBe(true);
    expect(fits("completed", step("active"))).toBe(false);
    expect(fits("canceled", null)).toBe(true);
    expect(fits("canceled", step("in_review"))).toBe(true);
    expect(fits("canceled", step("completed"))).toBe(false);
    expect(item({ currentStep: step("active", { position: 2 }) })).toBe(false);
    expect(item({ stepCount: 30, currentStep: step("active", { position: 30 }) })).toBe(true);
    expect(item({ stepCount: 31 })).toBe(false);
  });

  it("is overdue only while it is active or failed, open and has a due date", () => {
    expect(item({})).toBe(true);
    expect(item({ status: "failed", currentStep: step("failed") })).toBe(true);
    expect(item({ status: "paused" })).toBe(false);
    expect(item({ status: "canceled" })).toBe(false);
    expect(item({ status: "completed", currentStep: null })).toBe(false);
    expect(item({ projectClosed: true })).toBe(false);
    expect(item({ currentStep: step("active", { dueOn: null }) })).toBe(false);
  });

  it("is in a closed project only as the run of a project", () => {
    expect(item({ projectClosed: true, overdue: false })).toBe(true);
    expect(item({ projectClosed: true, overdue: false, scope: f.teamScope })).toBe(false);
  });
});

describe("history", () => {
  const event = (value: object) => f.accepts(contract.workflowRunEventSchema, { ...f.runEvent, ...value });
  const step = { id: "run-step-1", title: "Send" };

  it.each(contract.WORKFLOW_RUN_EVENT_KINDS)("says for %s exactly what belongs to it", (kind) => {
    const full = {
      kind,
      step: kind.startsWith("step_") ? step : null,
      reason: ["run_paused", "run_canceled", "run_migrated", "step_returned", "step_failed", "step_skipped"].includes(kind) ? "Because" : null,
      ...(kind === "run_migrated" ? { fromVersion: 1, toVersion: 2 } : {}),
    };
    expect(event(full)).toBe(true);
    expect(event({ ...full, step: full.step === null ? step : null })).toBe(false);
    expect(event({ ...full, reason: full.reason === null ? "Because" : null })).toBe(false);
    expect(event({ ...full, ...(kind === "run_migrated" ? { fromVersion: null, toVersion: null } : { fromVersion: 1, toVersion: 2 }) })).toBe(false);
  });

  it("moves a run only forward", () => {
    const moved = { kind: "run_migrated", reason: "Shorter" };
    expect(event({ ...moved, fromVersion: 2, toVersion: 2 })).toBe(false);
    expect(event({ ...moved, fromVersion: 3, toVersion: 2 })).toBe(false);
    expect(event({ ...moved, fromVersion: 1, toVersion: null })).toBe(false);
    expect(event({ ...moved, fromVersion: null, toVersion: 2 })).toBe(false);
    expect(event({ kind: "run_started", fromVersion: null, toVersion: 1 })).toBe(false);
    expect(event({ kind: "run_started", fromVersion: 1, toVersion: null })).toBe(false);
  });
});

describe("requests", () => {
  it("list open runs by default and take only switches that are on", () => {
    expect(contract.workflowRunListQuerySchema.parse({})).toEqual({ state: "open" });
    expect(contract.workflowRunListQuerySchema.parse({ state: "all", person: "me", overdue: "true", needsPerson: "true" })).toEqual({
      state: "all",
      person: "me",
      overdue: true,
      needsPerson: true,
    });
    for (const query of [{ state: "paused" }, { person: "user-1" }, { overdue: "false" }, { overdue: "" }, { needsPerson: "1" }]) {
      expect(f.accepts(contract.workflowRunListQuerySchema, query), JSON.stringify(query)).toBe(false);
    }
  });

  const start = { workflowId: "workflow-1", workflowVersion: 1, scope: { scopeType: "organization" }, name: "Run" };
  it("start with one person for each of at most 30 steps", () => {
    const people = (count: number) => Array.from({ length: count }, (_, index) => ({ stepKey: `step-${index}`, userId: "user-1" }));
    const starts = (value: unknown) => f.accepts(contract.workflowRunCreateRequestSchema, { ...start, people: value });
    expect(starts([])).toBe(true);
    expect(starts(people(30))).toBe(true);
    expect(starts(people(31))).toBe(false);
    expect(starts([...people(1), ...people(1)])).toBe(false);
    expect(starts([{ stepKey: "k".repeat(65), userId: "user-1" }])).toBe(false);
    expect(starts([{ stepKey: "step-1" }])).toBe(false);
  });

  it.each([0, -1, 1.5, "1", null, undefined])("take no template version %j", (number) => {
    expect(f.issuePaths(contract.workflowRunCreateRequestSchema, { ...start, workflowVersion: number })).toHaveProperty("workflowVersion");
    const move = { action: "migrate", reason: "Shorter", targetVersion: number, ...VERSION };
    expect(f.issuePaths(contract.workflowRunTransitionRequestSchema, move)).toHaveProperty("targetVersion");
  });

  it.each([
    ["run", contract.workflowRunTransitionRequestSchema, { pause: true, resume: false, cancel: true, migrate: true }],
    ["step", contract.workflowRunStepTransitionRequestSchema, { complete: false, submit: false, approve: false, return: true, fail: true, retry: false, skip: true }],
  ] as const)("send a reason exactly with the %s actions that need one", (_, schema, actions) => {
    for (const [action, needsReason] of Object.entries(actions)) {
      const request = { action, ...(action === "migrate" ? { targetVersion: 2 } : {}), ...VERSION };
      expect(f.accepts(schema, { ...request, reason: "Because" }), action).toBe(needsReason);
      expect(f.accepts(schema, request), action).toBe(!needsReason);
      if (needsReason) {
        expect(f.issuePaths(schema, request)).toEqual({ reason: ["Enter a reason."] });
        expect(f.issuePaths(schema, { ...request, reason: "  " })).toEqual({ reason: ["Enter a reason."] });
      }
      const complete = { ...request, ...(needsReason ? { reason: "Because" } : {}) };
      if (action !== "migrate") expect(f.accepts(schema, { ...complete, targetVersion: 2 }), action).toBe(false);
    }
    expect(f.issuePaths(schema, { action: "supersede", ...VERSION })).toHaveProperty("action");
    expect(f.issuePaths(schema, VERSION)).toHaveProperty("action");
  });

  it("replace at most 20 different ticks", () => {
    const ticks = (keys: unknown) => f.accepts(contract.workflowRunChecksRequestSchema, { checkedItemKeys: keys, ...VERSION });
    const keys = (count: number) => Array.from({ length: count }, (_, index) => `item-${index}`);
    expect(ticks(keys(20))).toBe(true);
    for (const value of [keys(21), ["item-1", "item-1"], [""], ["k".repeat(65)], [1], "item-1", undefined]) {
      expect(ticks(value), JSON.stringify(value)).toBe(false);
    }
  });

  it("send as proof a web address or a file, never both", () => {
    const send = (value: object) => f.accepts(contract.workflowRunEvidenceRequestSchema, { ...value, ...VERSION });
    const link = (url: string) => send({ kind: "external_url", url });
    const address = (length: number) => "https://example.test/".padEnd(length, "a");
    expect(link("http://example.test/a?b=c")).toBe(true);
    expect(link(address(2048))).toBe(true);
    for (const url of [
      address(2049), "javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,x", "vbscript:x",
      "ftp://example.test/x", "//example.test/x", "/app/x", "example.test", "https://user:pass@example.test/", "https://example.test/a\u0000", "",
    ]) {
      expect(link(url), url.slice(0, 60)).toBe(false);
    }
    expect(send({ kind: "external_url", url: address(30), fileRevisionId: "revision-1" })).toBe(false);
    expect(send({ kind: "file_revision", fileRevisionId: "revision-1", url: address(30) })).toBe(false);
    expect(send({ kind: "file_revision", url: address(30) })).toBe(false);
    expect(send({ kind: "external_url", fileRevisionId: "revision-1" })).toBe(false);
    expect(send({ kind: "checklist", url: address(30) })).toBe(false);
  });
});
