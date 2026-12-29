import { createBaselineRevision, type Baseline, type BaselineMilestone, type ReportingMode } from "../progress/index";
import {
  isNonEmptyReason,
  ok,
  validationFailed,
  type DomainError,
} from "../result/index";
import { authorizeLeaderApproval, requireLeader, type Actor } from "../roles/index";

// Two-track `Captured → Triage` intake (DEC-023, docs/spec/02 §Intake).
// Track 1 `In-Scope` links work without touching the baseline, budget or
// published snapshot. Track 2 `Out-of-Scope` records a `ScopeChange` proposal
// that changes the baseline only after approval (owner-only when
// `requiresOwnerApproval = true`, DEC-020). A request nobody will do ends as
// `rejected`. A retainer has no baseline: its ScopeChange records the decision.

export type IntakeState = "captured" | "triage" | "in_scope" | "out_of_scope" | "rejected";

/** Why a request or ScopeChange refuses a command: the `reason` of `422 TRANSITION_REJECTED`. */
export type IntakeRefusalReason =
  | "REQUEST_NOT_IN_TRIAGE"
  | "REQUEST_TRANSITION_NOT_ALLOWED"
  | "SCOPE_CHANGE_BASELINE_MISSING"
  | "SCOPE_CHANGE_STALE"
  | "SCOPE_CHANGE_NOT_OPEN";

/** A `DomainResult` whose refusal can carry its reason. */
export type IntakeResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DomainError & { readonly reason?: IntakeRefusalReason } };

function refused(reason: IntakeRefusalReason, message: string): IntakeResult<never> {
  return { ok: false, error: { code: "TRANSITION_REJECTED", message, reason } };
}

export interface IntakeItem {
  readonly id: string;
  readonly state: IntakeState;
  /** Source conversation/request reference, preserved through conversion. */
  readonly source_ref: string;
  /** Task created or linked by Track 1; set once. */
  readonly task_id: string | null;
  /** The proposed or approved ScopeChange of Track 2; empty again after a rejection. */
  readonly scope_change_id: string | null;
  /** Set exactly when the request is `rejected`. */
  readonly decision_reason?: string | null;
}

/** Idempotent: an item already in triage (or beyond) is returned unchanged. */
export function moveIntakeToTriage(item: IntakeItem): IntakeItem {
  return item.state === "captured" ? { ...item, state: "triage" } : item;
}

/**
 * The command that starts triage, by a leader. Idempotent in `triage`; a request
 * that was already decided is refused.
 */
export function startIntakeTriage(actor: Actor, item: IntakeItem): IntakeResult<IntakeItem> {
  const leader = requireLeader(actor, "triage a request");
  if (!leader.ok) return leader;
  if (item.state !== "captured" && item.state !== "triage") {
    return refused("REQUEST_TRANSITION_NOT_ALLOWED", "A decided intake item cannot return to triage.");
  }
  return ok(moveIntakeToTriage(item));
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
): IntakeResult<InScopeAcceptance> {
  const leader = requireLeader(actor, "triage a request");
  if (!leader.ok) return leader;
  if (item.state === "in_scope" && item.task_id !== null) {
    return ok({ item, created: false, project });
  }
  if (item.state !== "triage") {
    return refused("REQUEST_NOT_IN_TRIAGE", `An intake item in state ${item.state} cannot be accepted as In-Scope.`);
  }
  if (task_id.trim().length === 0) {
    return validationFailed("In-Scope acceptance needs a task to create or link.");
  }
  return ok({ item: { ...item, state: "in_scope", task_id }, created: true, project });
}

/** A leader ends a request nobody will do, from `captured` or `triage`. Final. */
export function rejectIntake(actor: Actor, item: IntakeItem, reason: string): IntakeResult<IntakeItem> {
  const leader = requireLeader(actor, "reject a request");
  if (!leader.ok) return leader;
  if (!isNonEmptyReason(reason)) {
    return validationFailed("Rejecting a request requires a non-empty reason.");
  }
  if (item.state !== "captured" && item.state !== "triage") {
    return refused("REQUEST_TRANSITION_NOT_ALLOWED", `An intake item in state ${item.state} cannot be rejected.`);
  }
  return ok({ ...item, state: "rejected", decision_reason: reason.trim() });
}

export type ScopeChangeStatus = "proposed" | "approved" | "rejected";

export interface ScopeChange {
  readonly id: string;
  readonly intake_id: string;
  readonly status: ScopeChangeStatus;
  /** The plan version it was proposed on; `null` only for a retainer. */
  readonly base_baseline_version: number | null;
  /** Signed schedule impact in calendar days (0 = no date change, recorded explicitly). */
  readonly schedule_impact_days: number;
  /** Signed cost/contract impact in whole rupiah. */
  readonly cost_impact_idr: number;
  readonly reason: string;
  readonly add_milestones: readonly BaselineMilestone[];
  readonly exclude_milestone_ids: readonly string[];
  readonly proposed_by: string;
  readonly decided_by: string | null;
  /** Set when the ScopeChange was rejected. */
  readonly decided_reason?: string | null;
}

export interface ScopeChangeProposalInput {
  readonly id: string;
  readonly schedule_impact_days: number;
  readonly cost_impact_idr: number;
  readonly reason: string;
  readonly add_milestones?: readonly BaselineMilestone[];
  readonly exclude_milestone_ids?: readonly string[];
}

/**
 * Track 2: records a proposal only; the active baseline is untouched. A finite
 * project needs a baseline; a retainer has none and takes no milestones.
 */
export function proposeScopeChange(
  actor: Actor,
  item: IntakeItem,
  baseline: Baseline | null,
  input: ScopeChangeProposalInput,
  reporting_mode: ReportingMode = "finite",
): IntakeResult<{ readonly item: IntakeItem; readonly scope_change: ScopeChange }> {
  const leader = requireLeader(actor, "triage a request");
  if (!leader.ok) return leader;
  if (item.state !== "triage") {
    return refused("REQUEST_NOT_IN_TRIAGE", `An intake item in state ${item.state} cannot become a ScopeChange.`);
  }
  if (reporting_mode === "finite" && baseline === null) {
    return refused("SCOPE_CHANGE_BASELINE_MISSING", "A finite project needs a baseline before its scope can change.");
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
  const add_milestones = input.add_milestones ?? [];
  const exclude_milestone_ids = input.exclude_milestone_ids ?? [];
  if (reporting_mode === "retainer" && add_milestones.length + exclude_milestone_ids.length > 0) {
    return validationFailed("A ScopeChange of a retainer has no milestones to add or exclude.");
  }
  const scope_change: ScopeChange = {
    id: input.id,
    intake_id: item.id,
    status: "proposed",
    base_baseline_version: reporting_mode === "retainer" || baseline === null ? null : baseline.baseline_version,
    schedule_impact_days: input.schedule_impact_days,
    cost_impact_idr: input.cost_impact_idr,
    reason: input.reason.trim(),
    add_milestones,
    exclude_milestone_ids,
    proposed_by: actor.id,
    decided_by: null,
  };
  return ok({ item: { ...item, state: "out_of_scope", scope_change_id: input.id }, scope_change });
}

/** The project a ScopeChange is decided on; `reporting_mode` is `finite` unless named. */
export interface ScopeChangeProject {
  readonly requiresOwnerApproval: boolean;
  readonly baseline: Baseline | null;
  readonly reporting_mode?: ReportingMode;
}

export interface ScopeChangeApproval<B extends Baseline | null> {
  readonly scope_change: ScopeChange;
  readonly baseline: B;
}

/**
 * Approves a proposed ScopeChange and creates the next baseline version.
 * The previous baseline stays immutable history. A retainer gets no baseline.
 */
export function approveScopeChange(
  actor: Actor,
  project: ScopeChangeProject & { readonly baseline: Baseline; readonly reporting_mode?: "finite" },
  change: ScopeChange,
): IntakeResult<ScopeChangeApproval<Baseline>>;
export function approveScopeChange(
  actor: Actor,
  project: ScopeChangeProject,
  change: ScopeChange,
): IntakeResult<ScopeChangeApproval<Baseline | null>>;
export function approveScopeChange(
  actor: Actor,
  project: ScopeChangeProject,
  change: ScopeChange,
): IntakeResult<ScopeChangeApproval<Baseline | null>> {
  const gate = authorizeLeaderApproval(actor, project.requiresOwnerApproval, "approve a baseline revision");
  if (!gate.ok) return gate;
  if (change.status !== "proposed") {
    return refused("SCOPE_CHANGE_NOT_OPEN", `A ${change.status} ScopeChange cannot be approved.`);
  }
  const current = project.reporting_mode === "retainer" ? null : project.baseline;
  const isStale =
    project.reporting_mode === "retainer"
      ? change.base_baseline_version !== null
      : current === null || change.base_baseline_version !== current.baseline_version;
  if (isStale) {
    return refused("SCOPE_CHANGE_STALE", "The ScopeChange was proposed against an older baseline; re-triage it.");
  }
  const scope_change: ScopeChange = { ...change, status: "approved", decided_by: actor.id };
  if (current === null) return ok({ scope_change, baseline: null });
  const revised = createBaselineRevision(current, {
    add_milestones: change.add_milestones,
    exclude_milestone_ids: change.exclude_milestone_ids,
    reason: change.reason,
  });
  if (!revised.ok) return revised;
  return ok({ scope_change, baseline: revised.value });
}

export interface ScopeChangeRejection {
  /** The request the ScopeChange was made from. */
  readonly item: IntakeItem;
  readonly reason: string;
}

/**
 * Rejects a proposed ScopeChange, on any base, and returns its request to
 * `triage`. Commands pass `rejection`; the form without it judges the right and
 * the status of the ScopeChange alone and records no reason.
 */
export function rejectScopeChange(
  actor: Actor,
  project: { readonly requiresOwnerApproval: boolean },
  change: ScopeChange,
): IntakeResult<ScopeChange>;
export function rejectScopeChange(
  actor: Actor,
  project: { readonly requiresOwnerApproval: boolean },
  change: ScopeChange,
  rejection: ScopeChangeRejection,
): IntakeResult<{ readonly item: IntakeItem; readonly scope_change: ScopeChange }>;
export function rejectScopeChange(
  actor: Actor,
  project: { readonly requiresOwnerApproval: boolean },
  change: ScopeChange,
  rejection?: ScopeChangeRejection,
): IntakeResult<ScopeChange | { readonly item: IntakeItem; readonly scope_change: ScopeChange }> {
  const gate = authorizeLeaderApproval(actor, project.requiresOwnerApproval, "decide a baseline revision");
  if (!gate.ok) return gate;
  if (rejection !== undefined && !isNonEmptyReason(rejection.reason)) {
    return validationFailed("Rejecting a ScopeChange requires a non-empty reason.");
  }
  if (change.status !== "proposed") {
    return refused("SCOPE_CHANGE_NOT_OPEN", `A ${change.status} ScopeChange cannot be rejected.`);
  }
  const rejected: ScopeChange = { ...change, status: "rejected", decided_by: actor.id };
  if (rejection === undefined) return ok(rejected);
  const { item, reason } = rejection;
  if (item.id !== change.intake_id || item.scope_change_id !== change.id || item.state !== "out_of_scope") {
    return refused("REQUEST_TRANSITION_NOT_ALLOWED", "Only the request of this ScopeChange returns to triage.");
  }
  return ok({
    item: { ...item, state: "triage", scope_change_id: null },
    scope_change: { ...rejected, decided_reason: reason.trim() },
  });
}
