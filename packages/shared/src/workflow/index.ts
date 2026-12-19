import {
  forbidden,
  isNonEmptyReason,
  ok,
  transitionRejected,
  validationFailed,
  type DomainResult,
} from "../result/index";
import { isLeader, requireLeader, ROLE_LABELS, type Actor, type OrgRole } from "../roles/index";
import { isReadyEvidence, type TaskEvidence } from "../task-status/index";

// Standalone multi-division `FR-08` workflow engine (DEC-023, DEC-028).
// Workflows own their step instructions and `WorkflowVersion`; an `FR-09`
// document link (`doc_id`) is optional. Runs pin their starting version and
// may be project-scoped or team/division/organization-scoped.

/** Flexible evidence: validated file/photo/PDF, external URL or required checklist. */
export type WorkflowEvidenceRule = "none" | "file" | "external_url" | "checklist" | "any";

export interface WorkflowStepDefinition {
  readonly key: string;
  readonly title: string;
  /** Built-in step instructions; never delegated to an FR-09 document. */
  readonly instructions: string;
  readonly evidence_rule: WorkflowEvidenceRule;
  /** Roles allowed to approve the step; empty when no approval gate. */
  readonly approver_roles: readonly Exclude<OrgRole, "staff">[];
  /** Optional reference to an FR-09 document. */
  readonly doc_id: string | null;
}

export interface WorkflowVersion {
  readonly workflow_id: string;
  readonly version: number;
  readonly steps: readonly WorkflowStepDefinition[];
}

export function validateWorkflowSteps(steps: readonly WorkflowStepDefinition[]): DomainResult<readonly WorkflowStepDefinition[]> {
  if (steps.length === 0) {
    return validationFailed("A workflow version needs at least one step.");
  }
  const keys = new Set<string>();
  for (const step of steps) {
    if (step.key.trim().length === 0 || keys.has(step.key)) {
      return validationFailed(`Workflow step keys must be unique and non-empty (${step.key}).`);
    }
    keys.add(step.key);
    if (!isNonEmptyReason(step.instructions)) {
      return validationFailed(`Workflow step ${step.key} needs built-in instructions.`);
    }
  }
  return ok(steps);
}

/**
 * Publishes the next version of a workflow. Existing versions (and runs pinned
 * to them) are untouched.
 */
export function publishWorkflowVersion(
  workflow_id: string,
  existing: readonly WorkflowVersion[],
  steps: readonly WorkflowStepDefinition[],
): DomainResult<WorkflowVersion> {
  const valid = validateWorkflowSteps(steps);
  if (!valid.ok) return valid;
  const latest = existing
    .filter((v) => v.workflow_id === workflow_id)
    .reduce((max, v) => Math.max(max, v.version), 0);
  return ok(Object.freeze({ workflow_id, version: latest + 1, steps: Object.freeze([...steps]) }));
}

export type WorkflowRunScope =
  | { readonly project_id: string; readonly owner_scope: null }
  | {
      readonly project_id: null;
      readonly owner_scope: { readonly kind: "team" | "business_unit" | "organization"; readonly id: string };
    };

export type WorkflowRunStatus = "active" | "completed" | "failed" | "canceled";

export interface WorkflowRun {
  readonly id: string;
  readonly workflow_id: string;
  readonly pinned_version: number;
  readonly project_id: string | null;
  readonly owner_scope: WorkflowRunScope["owner_scope"];
  readonly status: WorkflowRunStatus;
}

/** Starts a run pinned to `version`; exactly one of project or team/division/org scope. */
export function startWorkflowRun(
  id: string,
  version: WorkflowVersion,
  scope: WorkflowRunScope,
): DomainResult<WorkflowRun> {
  if (scope.project_id !== null) {
    if (scope.project_id.trim().length === 0 || scope.owner_scope !== null) {
      return validationFailed("A project-scoped run needs a project_id and no separate owner scope.");
    }
  } else if (scope.owner_scope === null || scope.owner_scope.id.trim().length === 0) {
    return validationFailed("A run without project_id must be scoped to a team, business unit or organization.");
  }
  return ok({
    id,
    workflow_id: version.workflow_id,
    pinned_version: version.version,
    project_id: scope.project_id,
    owner_scope: scope.owner_scope,
    status: "active",
  });
}

/** The version a run executes: always its pinned version, never the latest. */
export function resolveRunVersion(run: WorkflowRun, versions: readonly WorkflowVersion[]): WorkflowVersion | undefined {
  return versions.find((v) => v.workflow_id === run.workflow_id && v.version === run.pinned_version);
}

export interface WorkflowRunMigration {
  readonly run: WorkflowRun;
  readonly from_version: number;
  readonly to_version: number;
  readonly reason: string;
  readonly actor_id: string;
}

/** Explicit, audited opt-in migration of an active run to a newer version (Director/CTO/owner). */
export function migrateWorkflowRun(
  actor: Actor,
  run: WorkflowRun,
  target: WorkflowVersion,
  reason: string,
): DomainResult<WorkflowRunMigration> {
  const leader = requireLeader(actor, "migrate an active workflow run");
  if (!leader.ok) return leader;
  if (!isNonEmptyReason(reason)) {
    return validationFailed("Migrating a workflow run requires a non-empty audit reason.");
  }
  if (run.status !== "active") {
    return transitionRejected(`A ${run.status} workflow run cannot be migrated.`);
  }
  if (target.workflow_id !== run.workflow_id || target.version <= run.pinned_version) {
    return transitionRejected("A run can only migrate to a newer version of its own workflow.");
  }
  return ok({
    run: { ...run, pinned_version: target.version },
    from_version: run.pinned_version,
    to_version: target.version,
    reason: reason.trim(),
    actor_id: actor.id,
  });
}

function evidenceMatchesRule(rule: WorkflowEvidenceRule, evidence: readonly TaskEvidence[]): boolean {
  const ready = evidence.filter(isReadyEvidence);
  switch (rule) {
    case "none":
      return true;
    case "file":
      return ready.some((e) => e.kind === "file_revision");
    case "external_url":
      return ready.some((e) => e.kind === "external_url");
    case "checklist":
      return ready.some((e) => e.kind === "checklist");
    case "any":
      return ready.length > 0;
  }
}

/** Checks a step's evidence rule and, when gated, that the actor holds an approver role. */
export function evaluateWorkflowStepCompletion(
  actor: Actor,
  step: WorkflowStepDefinition,
  evidence: readonly TaskEvidence[],
): DomainResult<{ readonly step_key: string; readonly approved_by: string | null }> {
  if (!evidenceMatchesRule(step.evidence_rule, evidence)) {
    return transitionRejected(`Step ${step.key} requires ${step.evidence_rule} evidence.`);
  }
  if (step.approver_roles.length === 0) {
    return ok({ step_key: step.key, approved_by: null });
  }
  if (!isLeader(actor) || !step.approver_roles.some((role) => role === actor.role)) {
    return forbidden(`${ROLE_LABELS[actor.role]} cannot approve step ${step.key}.`);
  }
  return ok({ step_key: step.key, approved_by: actor.id });
}
