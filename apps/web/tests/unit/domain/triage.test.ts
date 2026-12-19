import {
  acceptIntakeInScope,
  approveScopeChange,
  computeWeightedMilestonePct,
  createInitialBaseline,
  moveIntakeToTriage,
  proposeScopeChange,
  rejectScopeChange,
  type IntakeItem,
  type ProjectScopeState,
  type ScopeChange,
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
