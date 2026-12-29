import {
  activationDueDate,
  canDecideWorkflowStep,
  canManageWorkflowRun,
  canSkipWorkflowStep,
  canWorkOnWorkflowRun,
  completeWorkflowStep,
  currentStepPerson,
  evaluateWorkflowStepCompletion,
  MAX_MIGRATED_STEP_ROWS,
  migrateWorkflowRun,
  nextWorkflowStep,
  planWorkflowMigration,
  publishWorkflowVersion,
  resolveRunVersion,
  resumeDueDate,
  startWorkflowRun,
  submitWorkflowStep,
  workflowRunCommandRefusal,
  workflowStepCommandRefusal,
  workflowStepProofState,
  type WorkflowEvidenceRule,
  type WorkflowMigrationInput,
  type WorkflowMigrationPlan,
  type WorkflowRunStatus,
  type WorkflowRunStep,
  type WorkflowRunStepStatus,
  type WorkflowStepDefinition,
  type WorkflowStepProof,
  type WorkflowStepWork,
  type WorkflowVersion,
} from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import { fixtureActors, fixtureProjects } from "../../helpers/domain-fixture";

const { owner, director, cto, teamAMember } = fixtureActors;

// Non-dev division routine (Operations / HR): no FR-09 document required.
const onboardingSteps: WorkflowStepDefinition[] = [
  {
    key: "prepare_laptop",
    title: "Prepare laptop",
    instructions: "Image the laptop and attach a photo of the asset tag.",
    evidence_rule: "file",
    approver_roles: [],
    doc_id: null,
  },
  {
    key: "account_checklist",
    title: "Create accounts",
    instructions: "Complete the account checklist.",
    evidence_rule: "checklist",
    approver_roles: ["director", "owner"],
    doc_id: "doc_optional_reference",
  },
];

function publish(existing: WorkflowVersion[], steps = onboardingSteps): WorkflowVersion {
  const result = publishWorkflowVersion("wf_onboarding", existing, steps);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("domain.workflow standalone FR-08 engine (DEC-023, DEC-028)", () => {
  it("authors a version with built-in instructions and no required document", () => {
    const v1 = publish([], [{ ...onboardingSteps[0]!, doc_id: null }]);
    expect(v1.version).toBe(1);
    expect(v1.steps.every((s) => s.doc_id === null)).toBe(true);
  });

  it("rejects empty instructions, empty step lists and duplicate keys", () => {
    expect(publishWorkflowVersion("wf", [], [])).toMatchObject({ ok: false });
    expect(publishWorkflowVersion("wf", [], [{ ...onboardingSteps[0]!, instructions: " " }])).toMatchObject({ ok: false });
    expect(publishWorkflowVersion("wf", [], [onboardingSteps[0]!, onboardingSteps[0]!])).toMatchObject({ ok: false });
  });

  it("runs project-scoped or team/division/org-scoped with nullable project_id", () => {
    const v1 = publish([]);
    expect(startWorkflowRun("run_p", v1, { project_id: fixtureProjects.sharedAB.id, owner_scope: null })).toMatchObject({
      ok: true,
      value: { project_id: fixtureProjects.sharedAB.id, pinned_version: 1 },
    });
    expect(startWorkflowRun("run_t", v1, { project_id: null, owner_scope: { kind: "team", id: "team_a" } })).toMatchObject({
      ok: true,
      value: { project_id: null, owner_scope: { kind: "team" } },
    });
    expect(startWorkflowRun("run_o", v1, { project_id: null, owner_scope: { kind: "organization", id: "org_synthetic" } })).toMatchObject({
      ok: true,
    });
    expect(startWorkflowRun("run_bad", v1, { project_id: null, owner_scope: { kind: "team", id: "" } })).toMatchObject({ ok: false });
  });

  it("publishing v2 applies to new runs only; in-flight v1 runs stay pinned", () => {
    const v1 = publish([]);
    const started = startWorkflowRun("run_1", v1, { project_id: null, owner_scope: { kind: "team", id: "team_a" } });
    if (!started.ok) throw new Error("start failed");
    const v2 = publish([v1], [...onboardingSteps, { ...onboardingSteps[0]!, key: "security_training", title: "Security training" }]);
    expect(v2.version).toBe(2);
    expect(started.value.pinned_version).toBe(1);
    expect(resolveRunVersion(started.value, [v1, v2])?.steps).toHaveLength(2);
    const newRun = startWorkflowRun("run_2", v2, { project_id: null, owner_scope: { kind: "team", id: "team_a" } });
    expect(newRun).toMatchObject({ ok: true, value: { pinned_version: 2 } });
  });

  it("migrating an active run is an explicit audited Director/CTO/owner opt-in", () => {
    const v1 = publish([]);
    const v2 = publish([v1]);
    const started = startWorkflowRun("run_1", v1, { project_id: fixtureProjects.sharedAB.id, owner_scope: null });
    if (!started.ok) throw new Error("start failed");
    expect(migrateWorkflowRun(teamAMember, started.value, v2, "Need new step")).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    expect(migrateWorkflowRun(director, started.value, v2, " ")).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(migrateWorkflowRun(director, started.value, v1, "Same version")).toMatchObject({ ok: false });
    for (const actor of [director, cto, owner]) {
      expect(migrateWorkflowRun(actor, started.value, v2, "Adopt security training")).toMatchObject({
        ok: true,
        value: { from_version: 1, to_version: 2, run: { pinned_version: 2 }, actor_id: actor.id },
      });
    }
    expect(migrateWorkflowRun(owner, { ...started.value, status: "completed" }, v2, "late")).toMatchObject({ ok: false });
  });

  it("accepts flexible evidence and enforces step approver roles", () => {
    const [fileStep, checklistStep] = onboardingSteps as [WorkflowStepDefinition, WorkflowStepDefinition];
    const photo = { kind: "file_revision" as const, file_revision_id: "fr_photo", validation_state: "validated" as const };
    const failed = { ...photo, validation_state: "failed" as const };
    expect(evaluateWorkflowStepCompletion(teamAMember, fileStep, [photo])).toMatchObject({ ok: true, value: { approved_by: null } });
    expect(evaluateWorkflowStepCompletion(teamAMember, fileStep, [failed])).toMatchObject({ ok: false });
    const checklist = { kind: "checklist" as const, checklist_id: "cl", required: true, completed: true };
    expect(evaluateWorkflowStepCompletion(teamAMember, checklistStep, [checklist])).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(evaluateWorkflowStepCompletion(cto, checklistStep, [checklist])).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(evaluateWorkflowStepCompletion(director, checklistStep, [checklist])).toMatchObject({ ok: true, value: { approved_by: director.id } });
    const urlStep: WorkflowStepDefinition = { ...fileStep, key: "campaign_link", evidence_rule: "external_url" };
    expect(evaluateWorkflowStepCompletion(teamAMember, urlStep, [{ kind: "external_url", url: "https://example.test/campaign" }])).toMatchObject({
      ok: true,
    });
  });
});

describe("step fields expected_output, checklist and due_in_days", () => {
  it("stay on the published version", () => {
    const step: WorkflowStepDefinition = {
      ...onboardingSteps[0]!,
      expected_output: "Signed handover form",
      checklist: [{ key: "tag", label: "Asset tag is readable" }],
      due_in_days: 5,
    };
    expect(publish([], [step]).steps).toEqual([step]);
  });
});

const checklist = [
  { key: "mail", label: "Mail account" },
  { key: "chat", label: "Chat account" },
];
const file: WorkflowStepProof = { kind: "file_revision", file_revision_id: "fr_1", validation_state: "validated" };
const link: WorkflowStepProof = { kind: "external_url", url: "https://example.test/result" };

describe("workflowStepProofState", () => {
  const state = (rule: WorkflowEvidenceRule, checked: readonly string[], proof: readonly WorkflowStepProof[], items = checklist) =>
    workflowStepProofState({ evidence_rule: rule, checklist: items }, checked, proof);
  const all = ["mail", "chat"];

  it("always requires every tick, whatever the evidence rule", () => {
    for (const [rule, proof] of [["none", []], ["file", [file]], ["external_url", [link]], ["checklist", []], ["any", [file]]] as const) {
      expect(state(rule, ["mail"], proof), rule).toBe("open_checklist");
      expect(state(rule, all, proof), rule).toBe("ready");
    }
  });

  it("asks the proof of the rule and names it before open ticks", () => {
    expect(state("file", all, [link])).toBe("missing_proof");
    expect(state("external_url", all, [file])).toBe("missing_proof");
    expect(state("file", [], [])).toBe("missing_proof");
    expect(state("file", all, [{ ...file, validation_state: "pending" }])).toBe("missing_proof");
  });

  it("takes a complete, non-empty checklist as proof for `any`, and nothing for a checklist rule without items", () => {
    expect(state("any", all, [])).toBe("ready");
    expect(state("any", ["mail"], [])).toBe("missing_proof");
    expect(state("any", [], [], [])).toBe("missing_proof");
    expect(state("any", [], [link], [])).toBe("ready");
    expect(state("checklist", [], [], [])).toBe("missing_proof");
    expect(workflowStepProofState({ evidence_rule: "none" }, [], [])).toBe("ready");
  });

  it("does not count a tick of an item the step does not have", () => {
    expect(state("checklist", ["mail", "removed_item"], [])).toBe("open_checklist");
  });
});

describe("rights on a run (KP-R1)", () => {
  const roles = { owner, director, cto, staff: teamAMember };
  const names = ["owner", "director", "cto", "staff"] as const;
  const allowed = (may: (name: (typeof names)[number]) => boolean) => names.filter(may);

  it("decides: the owner always, otherwise a listed scope leader who did not submit", () => {
    const decide = (approver_roles: WorkflowStepDefinition["approver_roles"], submitted_by: string, leads_scope = true) =>
      allowed((name) => canDecideWorkflowStep(roles[name], { leads_scope, approver_roles, submitted_by }));
    expect(decide(["director", "cto"], teamAMember.id)).toEqual(["owner", "director", "cto"]);
    expect(decide(["director"], teamAMember.id)).toEqual(["owner", "director"]);
    expect(decide(["director", "cto"], director.id)).toEqual(["owner", "cto"]);
    // Only the CTO is listed and the only CTO submitted: the owner is the way out.
    expect(decide(["cto"], cto.id)).toEqual(["owner"]);
    expect(decide(["director", "cto"], owner.id)).toEqual(["owner", "director", "cto"]);
    // A leader of another team, and a caller that wrongly says Staff lead the scope.
    expect(decide(["director", "cto"], teamAMember.id, false)).toEqual(["owner"]);
    const wronglyListed = ["staff"] as unknown as WorkflowStepDefinition["approver_roles"];
    expect(decide(wronglyListed, cto.id)).toEqual(["owner"]);
  });

  it("skips: a scope leader, who on a step with approval is also listed and not its person", () => {
    const skip = (approver_roles: WorkflowStepDefinition["approver_roles"], assignee_id: string, leads_scope = true) =>
      allowed((name) => canSkipWorkflowStep(roles[name], { leads_scope, approver_roles, assignee_id }));
    expect(skip([], teamAMember.id)).toEqual(["owner", "director", "cto"]);
    expect(skip([], director.id)).toEqual(["owner", "director", "cto"]);
    expect(skip(["cto"], teamAMember.id)).toEqual(["owner", "cto"]);
    // An approval step held by its own leader: that leader cannot skip it.
    expect(skip(["director", "cto"], director.id)).toEqual(["owner", "cto"]);
    expect(skip(["cto"], cto.id)).toEqual(["owner"]);
    expect(skip(["cto"], owner.id)).toEqual(["owner", "cto"]);
    expect(skip(["director"], teamAMember.id)).toEqual(["owner", "director"]);
    expect(skip([], teamAMember.id, false)).toEqual(["owner"]);
    expect(skip(["director", "cto"], teamAMember.id, false)).toEqual(["owner"]);
  });

  it("manages: the run owner, Staff included, and a scope leader", () => {
    const manage = (run_owner_id: string, leads_scope = true) =>
      allowed((name) => canManageWorkflowRun(roles[name], { leads_scope, run_owner_id }));
    expect(manage("usr_someone")).toEqual(["owner", "director", "cto"]);
    expect(manage(teamAMember.id)).toEqual(["owner", "director", "cto", "staff"]);
    expect(manage("usr_someone", false)).toEqual(["owner"]);
    expect(manage(director.id, false)).toEqual(["owner", "director"]);
    expect(manage(teamAMember.id, false)).toEqual(["owner", "staff"]);
  });

  it("works on the current step: its person, the run owner and a scope leader, and nobody else", () => {
    const work = (current_assignee_id: string | null, run_owner_id = "usr_someone", leads_scope = true) =>
      allowed((name) => canWorkOnWorkflowRun(roles[name], { leads_scope, run_owner_id, current_assignee_id }));
    expect(work("usr_someone")).toEqual(["owner", "director", "cto"]);
    expect(work(teamAMember.id)).toEqual(["owner", "director", "cto", "staff"]);
    expect(work("usr_someone", teamAMember.id)).toEqual(["owner", "director", "cto", "staff"]);
    expect(work(null)).toEqual(["owner", "director", "cto"]);
    expect(work("usr_someone", "usr_someone", false)).toEqual(["owner"]);
    expect(work(director.id, "usr_someone", false)).toEqual(["owner", "director"]);
    expect(work(teamAMember.id, "usr_someone", false)).toEqual(["owner", "staff"]);
    expect(work("usr_someone", director.id, false)).toEqual(["owner", "director"]);
    expect(work("usr_someone", teamAMember.id, false)).toEqual(["owner", "staff"]);
  });
});

describe("completing and submitting a step (Register C)", () => {
  const work: WorkflowStepWork = {
    run_status: "active",
    step_status: "active",
    step: { evidence_rule: "file", checklist, approver_roles: [] },
    checked_item_keys: ["mail", "chat"],
    proof: [file],
  };
  const gated: WorkflowStepWork = { ...work, step: { ...work.step, approver_roles: ["director"] } };

  it("completes only a step without approval and submits only one with approval", () => {
    expect(completeWorkflowStep(work)).toEqual({ ok: true, value: "completed" });
    expect(submitWorkflowStep(gated)).toEqual({ ok: true, value: "in_review" });
    const refusal = { ok: false, error: { code: "TRANSITION_REJECTED", reason: "STEP_ACTION_NOT_ALLOWED" } };
    expect(completeWorkflowStep(gated)).toMatchObject(refusal);
    expect(submitWorkflowStep(work)).toMatchObject(refusal);
  });

  it("refuses missing proof and open ticks", () => {
    for (const act of [() => completeWorkflowStep({ ...work, proof: [] }), () => submitWorkflowStep({ ...gated, proof: [] })]) {
      expect(act()).toMatchObject({ ok: false, error: { reason: "STEP_PROOF_MISSING" } });
    }
    const checked_item_keys = ["mail"];
    for (const act of [() => completeWorkflowStep({ ...work, checked_item_keys }), () => submitWorkflowStep({ ...gated, checked_item_keys })]) {
      expect(act()).toMatchObject({ ok: false, error: { reason: "STEP_CHECKLIST_OPEN" } });
    }
  });

  it("takes work only on the active step of an active run", () => {
    for (const run_status of ["paused", "completed", "failed", "canceled"] as const satisfies readonly WorkflowRunStatus[]) {
      expect(completeWorkflowStep({ ...work, run_status })).toMatchObject({ ok: false, error: { reason: "RUN_NOT_ACTIVE" } });
      expect(submitWorkflowStep({ ...gated, run_status })).toMatchObject({ ok: false, error: { reason: "RUN_NOT_ACTIVE" } });
    }
    const others = ["pending", "in_review", "completed", "skipped", "failed", "superseded"] as const satisfies readonly WorkflowRunStepStatus[];
    for (const step_status of others) {
      expect(completeWorkflowStep({ ...work, step_status })).toMatchObject({ ok: false, error: { reason: "STEP_NOT_CURRENT" } });
      expect(submitWorkflowStep({ ...gated, step_status })).toMatchObject({ ok: false, error: { reason: "STEP_NOT_CURRENT" } });
    }
  });
});

describe("commands by status (Register C)", () => {
  const RUN_STATUSES: WorkflowRunStatus[] = ["active", "paused", "failed", "completed", "canceled"];
  const STEP_STATUSES: WorkflowRunStepStatus[] = ["pending", "active", "in_review", "failed", "completed", "skipped", "superseded"];

  it.each([
    ["rename", ["active", "paused", "failed"]],
    ["change_owner", ["active", "paused", "failed"]],
    ["pause", ["active"]],
    ["resume", ["paused"]],
    ["cancel", ["active", "paused", "failed"]],
    ["migrate", ["active"]],
  ] as const)("a run takes %s while it is %j", (command, taken) => {
    for (const status of RUN_STATUSES) {
      expect(workflowRunCommandRefusal(command, status), status).toBe((taken as readonly string[]).includes(status) ? null : "RUN_NOT_ACTIVE");
    }
  });

  const [CURRENT, ACTION] = ["STEP_NOT_CURRENT", "STEP_ACTION_NOT_ALLOWED"] as const;
  it.each([
    //                 pending, active, in_review, failed, completed, skipped, superseded
    ["work", ["active"], [CURRENT, null, CURRENT, CURRENT, CURRENT, CURRENT, CURRENT]],
    ["approve", ["active"], [CURRENT, ACTION, null, ACTION, CURRENT, CURRENT, CURRENT]],
    ["return", ["active"], [CURRENT, ACTION, null, ACTION, CURRENT, CURRENT, CURRENT]],
    ["skip", ["active"], [CURRENT, null, ACTION, ACTION, CURRENT, CURRENT, CURRENT]],
    ["retry", ["active", "failed"], [CURRENT, ACTION, ACTION, null, CURRENT, CURRENT, CURRENT]],
    ["change_person", ["active", "paused", "failed"], [null, null, null, null, ACTION, ACTION, ACTION]],
  ] as const)("a step takes %s in a run that is %j, by its own status", (command, runs, answers) => {
    for (const run of RUN_STATUSES) {
      const refusals = STEP_STATUSES.map((step) => workflowStepCommandRefusal(command, run, step));
      expect(refusals, run).toEqual((runs as readonly string[]).includes(run) ? answers : STEP_STATUSES.map(() => "RUN_NOT_ACTIVE"));
    }
  });
});

describe("the current step", () => {
  it("is the first pending step by position, not by order in the list", () => {
    const step = (position: number, status: WorkflowRunStepStatus) => ({ position, status });
    expect(nextWorkflowStep([step(4, "pending"), step(3, "pending"), step(1, "completed"), step(2, "active")])).toEqual(step(3, "pending"));
    expect(nextWorkflowStep([step(1, "completed"), step(2, "skipped"), step(3, "superseded")])).toBeNull();
  });

  it("goes to the run owner when its person cannot act, and stays marked when neither can", () => {
    const only = (...able: string[]) => (id: string) => able.includes(id);
    expect(currentStepPerson("usr_step", "usr_run", only("usr_step", "usr_run"))).toEqual({ assignee_id: "usr_step", needs_reassignment: false });
    expect(currentStepPerson("usr_step", "usr_run", only("usr_run"))).toEqual({ assignee_id: "usr_run", needs_reassignment: false });
    expect(currentStepPerson("usr_step", "usr_run", only())).toEqual({ assignee_id: "usr_step", needs_reassignment: true });
  });

  it("is due whole WIB days after its activation, whatever the UTC date", () => {
    // 23:59 WIB on the 30th and one minute later.
    expect(activationDueDate(2, "2026-12-30T16:59:00Z")).toBe("2027-01-01");
    expect(activationDueDate(2, "2026-12-30T17:00:00Z")).toBe("2027-01-02");
    expect(activationDueDate(0, "2026-12-30T17:00:00Z")).toBe("2026-12-31");
    expect(activationDueDate(null, "2026-12-30T17:00:00Z")).toBeNull();
  });

  it("moves the due date by the paused WIB days, across midnight UTC", () => {
    // 06:30 WIB on the 21st to 07:30 WIB on the 24th: 3 WIB days, but 4 UTC dates.
    expect(resumeDueDate("2026-12-30", "2026-12-20T23:30:00Z", "2026-12-24T00:30:00Z")).toBe("2027-01-02");
    // 23:30 WIB on the 20th to 00:30 WIB on the 23rd: 3 WIB days in 49 hours.
    expect(resumeDueDate("2026-12-22", "2026-12-20T16:30:00Z", "2026-12-22T17:30:00Z")).toBe("2026-12-25");
    expect(resumeDueDate("2026-12-22", "2026-12-20T01:00:00Z", "2026-12-20T09:00:00Z")).toBe("2026-12-22");
    // Resumed two seconds "before" the pause, on the other side of midnight WIB.
    expect(resumeDueDate("2026-03-10", "2026-03-01T17:00:01Z", "2026-03-01T16:59:59Z")).toBe("2026-03-10");
    expect(resumeDueDate(null, "2026-12-20T01:00:00Z", "2026-12-24T01:00:00Z")).toBeNull();
  });
});

describe("planWorkflowMigration", () => {
  const RUN_OWNER = "usr_run_owner";
  const version = (number: number, keys: readonly string[]): WorkflowVersion => ({
    workflow_id: "wf_1",
    version: number,
    steps: keys.map((key) => ({ ...onboardingSteps[0]!, key })),
  });
  const row = (step_key: string, position: number, status: WorkflowRunStepStatus, attempt = 1): WorkflowRunStep => ({
    id: `${step_key}@1`,
    step_key,
    position,
    status,
    attempt,
    assignee_id: `usr_${step_key}`,
  });
  const plan = (steps: readonly WorkflowRunStep[], target: WorkflowVersion, more: Partial<WorkflowMigrationInput> = {}) =>
    planWorkflowMigration({
      run: { workflow_id: "wf_1", pinned_version: target.version - 1, status: "active" },
      run_owner_id: RUN_OWNER,
      steps,
      target,
      can_act: () => true,
      ...more,
    });
  /** What a service stores: changed rows first, then the new ones. */
  function rowsAfter(steps: readonly WorkflowRunStep[], done: WorkflowMigrationPlan): WorkflowRunStep[] {
    const positions = new Map(done.repositioned.map((moved) => [moved.id, moved.position]));
    return [
      ...steps.map((step) => ({
        ...step,
        status: done.superseded_ids.includes(step.id) ? ("superseded" as const) : step.status,
        position: positions.get(step.id) ?? step.position,
      })),
      ...done.added.map((added) => ({ ...added, id: `${added.step_key}@${done.to_version}` })),
    ];
  }
  function migrate(steps: readonly WorkflowRunStep[], target: WorkflowVersion, more: Partial<WorkflowMigrationInput> = {}) {
    const result = plan(steps, target, more);
    if (!result.ok) throw new Error(result.error.message);
    return { plan: result.value, rows: rowsAfter(steps, result.value) };
  }
  /** `id position status attempt person` of every row. */
  const table = (rows: readonly WorkflowRunStep[]) =>
    rows.map((r) => `${r.id} ${r.position} ${r.status} ${r.attempt} ${r.assignee_id}`);
  const keys = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);

  it("makes a new first step current and keeps the finished one at its new position", () => {
    const { plan: done, rows } = migrate([row("a", 1, "completed", 2), row("b", 2, "active", 3), row("c", 3, "pending")], version(2, ["z", "a", "b", "c"]));
    expect(table(rows)).toEqual([
      "a@1 2 completed 2 usr_a",
      "b@1 2 superseded 3 usr_b",
      "c@1 3 superseded 1 usr_c",
      "z@2 1 active 1 usr_run_owner",
      "b@2 3 pending 1 usr_b",
      "c@2 4 pending 1 usr_c",
    ]);
    expect(done).toMatchObject({ from_version: 1, to_version: 2, current: { step_key: "z", assignee_id: RUN_OWNER, needs_reassignment: false } });
  });

  it("leaves a removed finished and a removed skipped step as they are", () => {
    const { plan: done, rows } = migrate(
      [row("a", 1, "completed"), row("b", 2, "skipped"), row("c", 3, "completed"), row("d", 4, "active")],
      version(2, ["c", "d"]),
    );
    expect(table(rows)).toEqual([
      "a@1 1 completed 1 usr_a",
      "b@1 2 skipped 1 usr_b",
      "c@1 1 completed 1 usr_c",
      "d@1 4 superseded 1 usr_d",
      "d@2 2 active 1 usr_d",
    ]);
    // The plan names no other change, so status, text, proof and skip reason stay.
    expect(done.superseded_ids).toEqual(["d@1"]);
    expect(done.repositioned).toEqual([{ id: "c@1", position: 1 }]);
  });

  it("migrates the same run twice: a finished key that comes back counts, a superseded row does not", () => {
    const first = migrate([row("a", 1, "completed"), row("b", 2, "active"), row("c", 3, "pending")], version(2, ["c", "d"]));
    expect(table(first.rows)).toEqual([
      "a@1 1 completed 1 usr_a",
      "b@1 2 superseded 1 usr_b",
      "c@1 3 superseded 1 usr_c",
      "c@2 1 active 1 usr_c",
      "d@2 2 pending 1 usr_run_owner",
    ]);
    const second = migrate(first.rows, version(3, ["d", "b", "a", "c"]));
    expect(table(second.rows)).toEqual([
      "a@1 3 completed 1 usr_a",
      "b@1 2 superseded 1 usr_b",
      "c@1 3 superseded 1 usr_c",
      "c@2 1 superseded 1 usr_c",
      "d@2 2 superseded 1 usr_run_owner",
      "d@3 1 active 1 usr_run_owner",
      // `b` was set aside by the first move: its old person is not looked up again.
      "b@3 2 pending 1 usr_run_owner",
      "c@3 4 pending 1 usr_c",
    ]);
    expect(second.plan.superseded_ids).toEqual(["c@2", "d@2"]);
  });

  it("follows a changed order and does not touch a finished step that keeps its place", () => {
    const { plan: done, rows } = migrate(
      [row("a", 1, "completed"), row("b", 2, "skipped"), row("c", 3, "active"), row("d", 4, "pending")],
      version(2, ["a", "d", "c", "b"]),
    );
    expect(table(rows)).toEqual([
      "a@1 1 completed 1 usr_a",
      "b@1 4 skipped 1 usr_b",
      "c@1 3 superseded 1 usr_c",
      "d@1 4 superseded 1 usr_d",
      "d@2 2 active 1 usr_d",
      "c@2 3 pending 1 usr_c",
    ]);
    expect(done.repositioned).toEqual([{ id: "b@1", position: 4 }]);
  });

  it("starts a step that waits for approval again with its person", () => {
    const { rows } = migrate([row("a", 1, "in_review", 2), row("b", 2, "pending")], version(2, ["a", "b"]));
    expect(table(rows)).toEqual([
      "a@1 1 superseded 2 usr_a",
      "b@1 2 superseded 1 usr_b",
      "a@2 1 active 1 usr_a",
      "b@2 2 pending 1 usr_b",
    ]);
  });

  it("moves 30 open steps to 30 new keys: new rows are not counted", () => {
    const steps = keys("old", 30).map((key, index) => row(key, index + 1, index === 0 ? "active" : "pending"));
    const { rows } = migrate(steps, version(2, keys("new", 30)));
    expect(table(rows)).toEqual([
      ...steps.map((step) => `${step.id} ${step.position} superseded 1 ${step.assignee_id}`),
      ...keys("new", 30).map((key, index) => `${key}@2 ${index + 1} ${index === 0 ? "active" : "pending"} 1 ${RUN_OWNER}`),
    ]);
  });

  it("refuses more than 49 changed rows, and takes exactly 49", () => {
    const open = keys("open", 30).map((key, index) => row(key, index + 1, index === 0 ? "active" : "pending"));
    // Finished under an older version at position 30 and up, back at position 2 and up.
    const back = (count: number) => keys("back", count).map((key, index) => row(key, index + 31, "completed"));
    expect(plan([...open, ...back(29)], version(3, ["new", ...keys("back", 29)]))).toMatchObject({
      ok: false,
      error: { code: "TRANSITION_REJECTED", reason: "MIGRATION_TOO_LARGE" },
    });
    expect(plan([...open, ...back(20)], version(3, ["new", ...keys("back", 20)]))).toMatchObject({ ok: false, error: { reason: "MIGRATION_TOO_LARGE" } });

    const { plan: done, rows } = migrate([...open, ...back(19)], version(3, ["new", ...keys("back", 19)]));
    expect(done.superseded_ids.length + done.repositioned.length).toBe(49);
    expect(MAX_MIGRATED_STEP_ROWS).toBe(49);
    expect(table(rows)).toEqual([
      ...open.map((step) => `${step.id} ${step.position} superseded 1 ${step.assignee_id}`),
      ...back(19).map((step, index) => `${step.id} ${index + 2} completed 1 ${step.assignee_id}`),
      `new@3 1 active 1 ${RUN_OWNER}`,
    ]);
  });

  it("does not count a finished step that keeps its place, nor a row superseded before", () => {
    const open = keys("open", 30).map((key, index) => row(key, index + 1, index === 0 ? "active" : "pending"));
    const back = keys("back", 19).map((key, index) => row(key, index + 31, "completed"));
    const target = version(3, ["stay", ...keys("back", 19), "new"]);
    const stay = row("stay", 1, "completed");
    const old = { ...row("open1", 1, "superseded"), id: "open1@0" };
    for (const [label, steps] of [
      ["finished in place", [stay, ...open, ...back]],
      ["superseded before", [old, stay, ...open, ...back]],
    ] as const) {
      const { plan: done } = migrate(steps, target);
      expect(done.superseded_ids, label).toEqual(open.map((step) => step.id));
      expect(done.repositioned, label).toEqual(back.map((step, index) => ({ id: step.id, position: index + 2 })));
      expect(done.current, label).toMatchObject({ step_key: "new", assignee_id: RUN_OWNER });
    }
  });

  it("refuses a run that is not active, a version that is not newer, another workflow, and nothing left", () => {
    const steps = [row("a", 1, "completed"), row("b", 2, "active")];
    const target = version(2, ["a", "b"]);
    for (const status of ["paused", "failed", "completed", "canceled"] as const) {
      expect(plan(steps, target, { run: { workflow_id: "wf_1", pinned_version: 1, status } })).toMatchObject({
        ok: false,
        error: { code: "TRANSITION_REJECTED", reason: "RUN_NOT_ACTIVE" },
      });
    }
    for (const pinned_version of [2, 3]) {
      expect(plan(steps, target, { run: { workflow_id: "wf_1", pinned_version, status: "active" } })).toMatchObject({ ok: false });
    }
    expect(plan(steps, { ...target, workflow_id: "wf_other" })).toMatchObject({ ok: false });
    expect(plan(steps, version(2, ["a"]))).toMatchObject({ ok: false, error: { reason: "MIGRATION_NOTHING_LEFT" } });
  });

  it("gives only the step that becomes current to the run owner, and marks it when the run owner cannot act either", () => {
    const steps = [row("a", 1, "active"), row("b", 2, "pending")];
    const target = version(2, ["a", "b"]);
    const fallback = migrate(steps, target, { can_act: (id) => id === RUN_OWNER });
    expect(table(fallback.rows).slice(2)).toEqual([`a@2 1 active 1 ${RUN_OWNER}`, "b@2 2 pending 1 usr_b"]);
    expect(fallback.plan.current).toEqual({ step_key: "a", assignee_id: RUN_OWNER, needs_reassignment: false });

    const nobody = migrate(steps, target, { can_act: () => false });
    expect(table(nobody.rows).slice(2)).toEqual(["a@2 1 active 1 usr_a", "b@2 2 pending 1 usr_b"]);
    expect(nobody.plan.current).toEqual({ step_key: "a", assignee_id: "usr_a", needs_reassignment: true });

    // A new key has no old person: it starts with the run owner, who cannot act either.
    const added = migrate(steps, version(2, ["z", "a", "b"]), { can_act: () => false });
    expect(table(added.rows).slice(2)).toEqual([`z@2 1 active 1 ${RUN_OWNER}`, "a@2 2 pending 1 usr_a", "b@2 3 pending 1 usr_b"]);
    expect(added.plan.current).toEqual({ step_key: "z", assignee_id: RUN_OWNER, needs_reassignment: true });
  });

  it("leaves nextWorkflowStep on the pending row, not on a superseded one before it", () => {
    const { rows } = migrate([row("a", 1, "active"), row("b", 2, "pending")], version(2, ["x", "y", "b"]));
    expect(rows.filter((r) => r.status === "superseded").map((r) => r.position)).toEqual([1, 2]);
    expect(nextWorkflowStep(rows)).toMatchObject({ id: "y@2", position: 2 });
    const later = rows.map((r) => (r.id === "x@2" || r.id === "y@2" ? { ...r, status: "completed" as const } : r));
    expect(nextWorkflowStep(later)).toMatchObject({ id: "b@2", position: 3 });
  });
});
