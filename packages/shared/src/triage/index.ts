import { createBaselineRevision, type Baseline, type BaselineMilestone } from "../progress/index";
import {
  isNonEmptyReason,
  ok,
  transitionRejected,
  validationFailed,
  type DomainResult,
} from "../result/index";
import { authorizeLeaderApproval, requireLeader, type Actor } from "../roles/index";

// Two-track `Captured → Triage` intake (DEC-023, docs/spec/02 §Intake).
// Track 1 `In-Scope` links work without touching the baseline, budget or
// published snapshot. Track 2 `Out-of-Scope` records a `ScopeChange` proposal
// that changes the baseline only after approval (owner-only when
// `requiresOwnerApproval = true`, DEC-020).

export type IntakeState = "captured" | "triage" | "in_scope" | "out_of_scope";

export interface IntakeItem {
  readonly id: string;
  readonly state: IntakeState;
  /** Source conversation/request reference, preserved through conversion. */
  readonly source_ref: string;
  /** Task created or linked by Track 1; set once. */
  readonly task_id: string | null;
  /** ScopeChange created by Track 2; set once. */
  readonly scope_change_id: string | null;
}

/** Idempotent: an item already in triage (or beyond) is returned unchanged. */
export function moveIntakeToTriage(item: IntakeItem): IntakeItem {
  return item.state === "captured" ? { ...item, state: "triage" } : item;
}

/** Project-level values that Track 1 and unapproved Track 2 must never change. */
export interface ProjectScopeState {
  readonly baseline_version: number;
  readonly budget_version: number;
  readonly published_snapshot_version: number | null;
}

export interface InScopeAcceptance {
  readonly item: IntakeItem;
  /** True on the first conversion, false on an idempotent retry. */
  readonly created: boolean;
  readonly project: ProjectScopeState;
}

/**
 * Track 1: `Director`, `CTO` or `owner` accepts as In-Scope, creating or
 * linking one accountable task. A retry returns the same task link.
 */
export function acceptIntakeInScope(
  actor: Actor,
  item: IntakeItem,
  project: ProjectScopeState,
  task_id: string,
): DomainResult<InScopeAcceptance> {
  const leader = requireLeader(actor, "triage a request");
  if (!leader.ok) return leader;
  if (item.state === "in_scope" && item.task_id !== null) {
    return ok({ item, created: false, project });
  }
  if (item.state !== "triage") {
    return transitionRejected(`An intake item in state ${item.state} cannot be accepted as In-Scope.`);
  }
  if (task_id.trim().length === 0) {
    return validationFailed("In-Scope acceptance needs a task to create or link.");
  }
  return ok({ item: { ...item, state: "in_scope", task_id }, created: true, project });
}

export type ScopeChangeStatus = "proposed" | "approved" | "rejected";

export interface ScopeChange {
  readonly id: string;
  readonly intake_id: string;
  readonly status: ScopeChangeStatus;
  readonly base_baseline_version: number;
  /** Signed schedule impact in calendar days (0 = no date change, recorded explicitly). */
  readonly schedule_impact_days: number;
  /** Signed cost/contract impact in whole rupiah. */
  readonly cost_impact_idr: number;
  readonly reason: string;
  readonly add_milestones: readonly BaselineMilestone[];
  readonly exclude_milestone_ids: readonly string[];
  readonly proposed_by: string;
  readonly decided_by: string | null;
}

export interface ScopeChangeProposalInput {
  readonly id: string;
  readonly schedule_impact_days: number;
  readonly cost_impact_idr: number;
  readonly reason: string;
  readonly add_milestones?: readonly BaselineMilestone[];
  readonly exclude_milestone_ids?: readonly string[];
}

/** Track 2: records a proposal only; the active baseline is untouched. */
export function proposeScopeChange(
  actor: Actor,
  item: IntakeItem,
  baseline: Baseline,
  input: ScopeChangeProposalInput,
): DomainResult<{ readonly item: IntakeItem; readonly scope_change: ScopeChange }> {
  const leader = requireLeader(actor, "triage a request");
  if (!leader.ok) return leader;
  if (item.state !== "triage") {
    return transitionRejected(`An intake item in state ${item.state} cannot become a ScopeChange.`);
  }
  if (!Number.isSafeInteger(input.schedule_impact_days)) {
    return validationFailed("A ScopeChange must record schedule impact as whole calendar days.");
  }
  if (!Number.isSafeInteger(input.cost_impact_idr)) {
    return validationFailed("A ScopeChange must record IDR cost/contract impact as whole rupiah.");
  }
  if (!isNonEmptyReason(input.reason)) {
    return validationFailed("A ScopeChange requires a non-empty audit reason.");
  }
  const scope_change: ScopeChange = {
    id: input.id,
    intake_id: item.id,
    status: "proposed",
    base_baseline_version: baseline.baseline_version,
    schedule_impact_days: input.schedule_impact_days,
    cost_impact_idr: input.cost_impact_idr,
    reason: input.reason.trim(),
    add_milestones: input.add_milestones ?? [],
    exclude_milestone_ids: input.exclude_milestone_ids ?? [],
    proposed_by: actor.id,
    decided_by: null,
  };
  return ok({ item: { ...item, state: "out_of_scope", scope_change_id: input.id }, scope_change });
}

/**
 * Approves a proposed ScopeChange and creates the next baseline version.
 * The previous baseline stays immutable history.
 */
export function approveScopeChange(
  actor: Actor,
  project: { readonly requiresOwnerApproval: boolean; readonly baseline: Baseline },
  change: ScopeChange,
): DomainResult<{ readonly scope_change: ScopeChange; readonly baseline: Baseline }> {
  const gate = authorizeLeaderApproval(actor, project.requiresOwnerApproval, "approve a baseline revision");
  if (!gate.ok) return gate;
  if (change.status !== "proposed") {
    return transitionRejected(`A ${change.status} ScopeChange cannot be approved.`);
  }
  if (change.base_baseline_version !== project.baseline.baseline_version) {
    return transitionRejected("The ScopeChange was proposed against an older baseline; re-triage it.");
  }
  const revised = createBaselineRevision(project.baseline, {
    add_milestones: change.add_milestones,
    exclude_milestone_ids: change.exclude_milestone_ids,
    reason: change.reason,
  });
  if (!revised.ok) return revised;
  return ok({ scope_change: { ...change, status: "approved", decided_by: actor.id }, baseline: revised.value });
}

export function rejectScopeChange(
  actor: Actor,
  project: { readonly requiresOwnerApproval: boolean },
  change: ScopeChange,
): DomainResult<ScopeChange> {
  const gate = authorizeLeaderApproval(actor, project.requiresOwnerApproval, "decide a baseline revision");
  if (!gate.ok) return gate;
  if (change.status !== "proposed") {
    return transitionRejected(`A ${change.status} ScopeChange cannot be rejected.`);
  }
  return ok({ ...change, status: "rejected", decided_by: actor.id });
}
