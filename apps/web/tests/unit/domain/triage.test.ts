import {
  acceptIntakeInScope,
  approveScopeChange,
  computeWeightedMilestonePct,
  createInitialBaseline,
  moveIntakeToTriage,
  proposeScopeChange,
  rejectIntake,
  rejectScopeChange,
  startIntakeTriage,
  type IntakeItem,
  type IntakeState,
  type ProjectScopeState,
  type ScopeChange,
  type ScopeChangeProject,
  type ScopeChangeProposalInput,
} from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import {
  fixtureActors,
  fixtureBaselineV1Milestones,
  fixtureV2AddedMilestone,
  fixtureV2Reason,
} from "../../helpers/domain-fixture";

const { owner, director, cto, teamAMember } = fixtureActors;

const captured: IntakeItem = {
  id: "int_1",
  state: "captured",
  source_ref: "thread:client-request-17",
  task_id: null,
  scope_change_id: null,
};
const projectState: ProjectScopeState = { baseline_version: 1, budget_version: 3, published_snapshot_version: 1 };
const v1 = createInitialBaseline(fixtureBaselineV1Milestones);

function proposed(): ScopeChange {
  const result = proposeScopeChange(director, moveIntakeToTriage(captured), v1, {
    id: "sc_1",
    schedule_impact_days: 14,
    cost_impact_idr: 5_000_000,
    reason: fixtureV2Reason,
    add_milestones: [fixtureV2AddedMilestone],
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.scope_change;
}

describe("domain.triage Captured → Triage (DEC-023)", () => {
  it("is idempotent and preserves source context", () => {
    const triaged = moveIntakeToTriage(captured);
    expect(triaged).toMatchObject({ state: "triage", source_ref: captured.source_ref });
    expect(moveIntakeToTriage(triaged)).toBe(triaged);
  });
});

describe("Track 1 In-Scope", () => {
  it("links one task without changing baseline_version, Budget or PublicSnapshot", () => {
    const result = acceptIntakeInScope(cto, moveIntakeToTriage(captured), projectState, "tsk_fix_typo");
    expect(result).toMatchObject({ ok: true, value: { created: true, item: { state: "in_scope", task_id: "tsk_fix_typo" } } });
    expect(result.ok && result.value.project).toEqual(projectState);
  });

  it("a retry returns the same task link without creating another", () => {
    const first = acceptIntakeInScope(director, moveIntakeToTriage(captured), projectState, "tsk_fix_typo");
    if (!first.ok) throw new Error("first acceptance failed");
    const retry = acceptIntakeInScope(director, first.value.item, projectState, "tsk_other");
    expect(retry).toMatchObject({ ok: true, value: { created: false, item: { task_id: "tsk_fix_typo" } } });
  });

  it("Staff cannot triage", () => {
    expect(acceptIntakeInScope(teamAMember, moveIntakeToTriage(captured), projectState, "tsk_x")).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });

  it("an untriaged item cannot be accepted", () => {
    expect(acceptIntakeInScope(director, captured, projectState, "tsk_x")).toMatchObject({
      ok: false,
      error: { code: "TRANSITION_REJECTED" },
    });
  });
});

describe("Track 2 Out-of-Scope ScopeChange", () => {
  it("requires schedule impact, IDR cost impact and a non-empty audit reason", () => {
    const triaged = moveIntakeToTriage(captured);
    const base = { id: "sc_x", schedule_impact_days: 0, cost_impact_idr: 0, reason: "Adds a deliverable" };
    expect(proposeScopeChange(director, triaged, v1, base)).toMatchObject({ ok: true });
    expect(proposeScopeChange(director, triaged, v1, { ...base, reason: "" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(proposeScopeChange(director, triaged, v1, { ...base, schedule_impact_days: 1.5 })).toMatchObject({ ok: false });
    expect(proposeScopeChange(director, triaged, v1, { ...base, cost_impact_idr: Number.NaN })).toMatchObject({ ok: false });
    expect(proposeScopeChange(teamAMember, triaged, v1, base)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  });

  it("a proposal alone leaves the active baseline unchanged", () => {
    const change = proposed();
    expect(change.status).toBe("proposed");
    expect(v1.baseline_version).toBe(1);
    expect(computeWeightedMilestonePct(v1.milestones)).toMatchObject({ weighted_milestone_pct: 50 });
  });

  it("Director/CTO approve on standard projects: v2 recalculates to 40% and v1 stays immutable", () => {
    for (const actor of [director, cto]) {
      const result = approveScopeChange(actor, { requiresOwnerApproval: false, baseline: v1 }, proposed());
      if (!result.ok) throw new Error(result.error.message);
      expect(result.value.scope_change).toMatchObject({ status: "approved", decided_by: actor.id });
      expect(result.value.baseline.baseline_version).toBe(2);
      expect(computeWeightedMilestonePct(result.value.baseline.milestones)).toMatchObject({ weighted_milestone_pct: 40 });
      expect(computeWeightedMilestonePct(v1.milestones)).toMatchObject({ weighted_milestone_pct: 50 });
    }
  });

  it("strategic projects (requiresOwnerApproval) return 403 to unilateral Director/CTO approval; owner approves", () => {
    const strategic = { requiresOwnerApproval: true, baseline: v1 };
    for (const actor of [director, cto]) {
      expect(approveScopeChange(actor, strategic, proposed())).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
    expect(approveScopeChange(teamAMember, { requiresOwnerApproval: false, baseline: v1 }, proposed())).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    expect(approveScopeChange(owner, strategic, proposed())).toMatchObject({ ok: true, value: { baseline: { baseline_version: 2 } } });
  });

  it("decided or stale proposals cannot be approved again", () => {
    const approved = approveScopeChange(owner, { requiresOwnerApproval: false, baseline: v1 }, proposed());
    if (!approved.ok) throw new Error("approval failed");
    expect(approveScopeChange(owner, { requiresOwnerApproval: false, baseline: v1 }, approved.value.scope_change)).toMatchObject({
      ok: false,
      error: { code: "TRANSITION_REJECTED" },
    });
    // Proposed against v1 but the project is already on v2.
    expect(approveScopeChange(owner, { requiresOwnerApproval: false, baseline: approved.value.baseline }, proposed())).toMatchObject({
      ok: false,
      error: { code: "TRANSITION_REJECTED" },
    });
  });

  it("approving a ScopeChange with invalid or duplicate added milestones returns VALIDATION_FAILED, never throws (review R3 finding 3)", () => {
    const project = { requiresOwnerApproval: false, baseline: v1 };
    const badWeight: ScopeChange = { ...proposed(), add_milestones: [{ ...fixtureV2AddedMilestone, weight: 0 }] };
    const duplicated: ScopeChange = { ...proposed(), add_milestones: [fixtureV2AddedMilestone, fixtureV2AddedMilestone] };
    for (const change of [badWeight, duplicated]) {
      let result: ReturnType<typeof approveScopeChange> | undefined;
      expect(() => {
        result = approveScopeChange(director, project, change);
      }).not.toThrow();
      expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
  });

  it("rejection leaves the baseline unchanged and honors the owner gate", () => {
    expect(rejectScopeChange(director, { requiresOwnerApproval: true }, proposed())).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    expect(rejectScopeChange(director, { requiresOwnerApproval: false }, proposed())).toMatchObject({
      ok: true,
      value: { status: "rejected" },
    });
    expect(v1.baseline_version).toBe(1);
  });
});

const roles = { owner, director, cto, staff: teamAMember };
const roleNames = ["owner", "director", "cto", "staff"] as const;
const leaders = ["owner", "director", "cto"];
const states: readonly IntakeState[] = ["captured", "triage", "in_scope", "out_of_scope", "rejected"];
const inState = (state: IntakeState): IntakeItem => ({
  ...captured,
  state,
  task_id: state === "in_scope" ? "tsk_1" : null,
  scope_change_id: state === "out_of_scope" ? "sc_1" : null,
});

/** `FORBIDDEN`, a reason, another error code, or `ok`. */
function outcome(result: { ok: true } | { ok: false; error: { code: string; reason?: string } }): string {
  return result.ok ? "ok" : (result.error.reason ?? result.error.code);
}

describe("every change of a request, for all four roles", () => {
  it("starts triage by a leader, changes nothing beyond it, and refuses a rejected request", () => {
    for (const name of roleNames) {
      for (const state of states) {
        const expected = !leaders.includes(name) ? "FORBIDDEN" : state === "captured" || state === "triage" ? "ok" : "REQUEST_TRANSITION_NOT_ALLOWED";
        const item = inState(state);
        const result = startIntakeTriage(roles[name], item);
        expect(outcome(result), `${name} ${state}`).toBe(expected);
        if (result.ok) expect(result.value).toEqual(state === "captured" ? { ...item, state: "triage" } : item);
      }
    }
    expect(startIntakeTriage(owner, inState("rejected"))).toMatchObject({ ok: false, error: { code: "TRANSITION_REJECTED" } });
  });

  it("accepts from triage only", () => {
    for (const name of roleNames) {
      for (const state of states) {
        const expected = !leaders.includes(name) ? "FORBIDDEN" : state === "triage" || state === "in_scope" ? "ok" : "REQUEST_NOT_IN_TRIAGE";
        expect(outcome(acceptIntakeInScope(roles[name], inState(state), projectState, "tsk_2")), `${name} ${state}`).toBe(expected);
      }
    }
  });

  it("rejects with a reason from captured or triage only, and for good", () => {
    for (const name of roleNames) {
      for (const state of states) {
        const allowed = state === "captured" || state === "triage";
        const expected = !leaders.includes(name) ? "FORBIDDEN" : allowed ? "ok" : "REQUEST_TRANSITION_NOT_ALLOWED";
        expect(outcome(rejectIntake(roles[name], inState(state), "Not planned")), `${name} ${state}`).toBe(expected);
      }
    }
    expect(rejectIntake(director, captured, "  Not planned this year ")).toEqual({
      ok: true,
      value: { ...captured, state: "rejected", decision_reason: "Not planned this year" },
    });
    expect(outcome(rejectIntake(director, captured, " "))).toBe("VALIDATION_FAILED");
    expect(moveIntakeToTriage(inState("rejected")).state).toBe("rejected");
  });
});

describe("every change of a scope change, for all four roles on each kind of project", () => {
  const input: ScopeChangeProposalInput = { id: "sc_1", schedule_impact_days: 14, cost_impact_idr: -500_000, reason: fixtureV2Reason };
  const finiteInput = { ...input, add_milestones: [fixtureV2AddedMilestone] };
  const projects: Record<"standard" | "strategic" | "retainer" | "strategic retainer", ScopeChangeProject> = {
    standard: { requiresOwnerApproval: false, baseline: v1 },
    strategic: { requiresOwnerApproval: true, baseline: v1, reporting_mode: "finite" },
    retainer: { requiresOwnerApproval: false, baseline: null, reporting_mode: "retainer" },
    "strategic retainer": { requiresOwnerApproval: true, baseline: null, reporting_mode: "retainer" },
  };
  const kinds = Object.keys(projects) as (keyof typeof projects)[];
  const propose = (project: ScopeChangeProject, actor = director, item = inState("triage")) =>
    proposeScopeChange(actor, item, project.baseline, project.reporting_mode === "retainer" ? input : finiteInput, project.reporting_mode);
  function open(project: ScopeChangeProject) {
    const result = propose(project);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }
  const mayDecide = (name: string, project: ScopeChangeProject) =>
    project.requiresOwnerApproval ? name === "owner" : leaders.includes(name);

  it("proposes from triage only, by a leader, also on a strategic project", () => {
    for (const kind of kinds) {
      for (const name of roleNames) {
        for (const state of states) {
          const expected = !leaders.includes(name) ? "FORBIDDEN" : state === "triage" ? "ok" : "REQUEST_NOT_IN_TRIAGE";
          expect(outcome(propose(projects[kind], roles[name], inState(state))), `${kind} ${name} ${state}`).toBe(expected);
        }
      }
      expect(open(projects[kind])).toMatchObject({
        item: { state: "out_of_scope", scope_change_id: "sc_1" },
        scope_change: { status: "proposed", base_baseline_version: projects[kind].baseline?.baseline_version ?? null },
      });
    }
  });

  it("has a null base only on a retainer, which takes no milestones", () => {
    const triaged = inState("triage");
    expect(outcome(proposeScopeChange(director, triaged, null, input))).toBe("SCOPE_CHANGE_BASELINE_MISSING");
    expect(outcome(proposeScopeChange(director, triaged, null, finiteInput, "retainer"))).toBe("VALIDATION_FAILED");
    expect(outcome(proposeScopeChange(director, triaged, null, { ...input, exclude_milestone_ids: ["ms_build"] }, "retainer"))).toBe("VALIDATION_FAILED");
    expect(proposeScopeChange(director, triaged, v1, input, "retainer")).toMatchObject({ ok: true, value: { scope_change: { base_baseline_version: null } } });
  });

  it("approves by the project leader, on a strategic project by the owner alone; a retainer gets no baseline", () => {
    for (const kind of kinds) {
      const project = projects[kind];
      const { scope_change } = open(project);
      for (const name of roleNames) {
        const result = approveScopeChange(roles[name], project, scope_change);
        expect(outcome(result), `${kind} ${name}`).toBe(mayDecide(name, project) ? "ok" : "FORBIDDEN");
        if (!result.ok) continue;
        expect(result.value.scope_change).toEqual({ ...scope_change, status: "approved", decided_by: roles[name].id });
        expect(result.value.baseline?.baseline_version ?? null).toBe(project.baseline === null ? null : 2);
      }
      for (const status of ["approved", "rejected"] as const) {
        expect(outcome(approveScopeChange(owner, project, { ...scope_change, status })), `${kind} ${status}`).toBe("SCOPE_CHANGE_NOT_OPEN");
      }
    }
  });

  it("refuses to approve on a stale base, in both directions of the null base", () => {
    const finite = open(projects.standard).scope_change;
    const retainer = open(projects.retainer).scope_change;
    const v2 = { ...v1, baseline_version: 2 };
    expect(outcome(approveScopeChange(owner, { ...projects.standard, baseline: v2 }, finite))).toBe("SCOPE_CHANGE_STALE");
    expect(outcome(approveScopeChange(owner, { ...projects.standard, baseline: null }, finite))).toBe("SCOPE_CHANGE_STALE");
    expect(outcome(approveScopeChange(owner, projects.standard, retainer))).toBe("SCOPE_CHANGE_STALE");
    expect(outcome(approveScopeChange(owner, { ...projects.standard, baseline: null }, retainer))).toBe("SCOPE_CHANGE_STALE");
    expect(outcome(approveScopeChange(owner, projects.retainer, finite))).toBe("SCOPE_CHANGE_STALE");
  });

  it("rejects with a reason on any base and returns the request to triage", () => {
    for (const kind of kinds) {
      const project = projects[kind];
      const { item, scope_change } = open(project);
      for (const name of roleNames) {
        const result = rejectScopeChange(roles[name], project, scope_change, { item, reason: " Too expensive " });
        expect(outcome(result), `${kind} ${name}`).toBe(mayDecide(name, project) ? "ok" : "FORBIDDEN");
        if (!result.ok) continue;
        expect(result.value).toEqual({
          item: { ...item, state: "triage", scope_change_id: null },
          scope_change: { ...scope_change, status: "rejected", decided_by: roles[name].id, decided_reason: "Too expensive" },
        });
        // The request can be proposed again.
        expect(outcome(propose(project, director, result.value.item))).toBe("ok");
      }
      expect(outcome(rejectScopeChange(owner, project, scope_change, { item, reason: " " }))).toBe("VALIDATION_FAILED");
      for (const status of ["approved", "rejected"] as const) {
        expect(outcome(rejectScopeChange(owner, project, { ...scope_change, status }, { item, reason: "No" })), `${kind} ${status}`).toBe("SCOPE_CHANGE_NOT_OPEN");
      }
      expect(outcome(rejectScopeChange(owner, project, { ...scope_change, base_baseline_version: 9 }, { item, reason: "No" }))).toBe("ok");
    }
  });

  it("returns only its own request, and only one that is out of scope", () => {
    const { item, scope_change } = open(projects.standard);
    const reject = (other: IntakeItem) => outcome(rejectScopeChange(owner, projects.standard, scope_change, { item: other, reason: "No" }));
    expect(reject({ ...item, id: "int_other" })).toBe("REQUEST_TRANSITION_NOT_ALLOWED");
    // The request is linked to another scope change, or to none.
    expect(reject({ ...item, scope_change_id: "sc_2" })).toBe("REQUEST_TRANSITION_NOT_ALLOWED");
    expect(reject({ ...item, scope_change_id: null })).toBe("REQUEST_TRANSITION_NOT_ALLOWED");
    for (const state of ["captured", "triage", "in_scope", "rejected"] as const) {
      expect(reject({ ...item, state }), state).toBe("REQUEST_TRANSITION_NOT_ALLOWED");
    }
  });
});
