import {
  evaluateWorkflowStepCompletion,
  migrateWorkflowRun,
  publishWorkflowVersion,
  resolveRunVersion,
  startWorkflowRun,
  type WorkflowStepDefinition,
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
