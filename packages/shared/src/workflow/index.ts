import {
  forbidden,
  isNonEmptyReason,
  ok,
  transitionRejected,
  validationFailed,
  type DomainError,
  type DomainResult,
} from "../result/index";
import { isLeader, requireLeader, ROLE_LABELS, type Actor, type OrgRole } from "../roles/index";
import { isReadyEvidence, type TaskEvidence } from "../task-status/index";
import { addCalendarDays, calendarDaysBetween, toWibCalendarDate, type CalendarDate, type Instant } from "../time/index";

// Standalone multi-division `FR-08` workflow engine (DEC-023, DEC-028).
// Workflows own their step instructions and `WorkflowVersion`; an `FR-09`
// document link (`doc_id`) is optional. Runs pin their starting version and
// may be project-scoped or team/division/organization-scoped.

/** Flexible evidence: validated file/photo/PDF, external URL or required checklist. */
export type WorkflowEvidenceRule = "none" | "file" | "external_url" | "checklist" | "any";

export interface WorkflowChecklistItem {
  readonly key: string;
  readonly label: string;
}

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
  /** What the step should produce, in plain words. */
  readonly expected_output?: string | null;
  /** Items to tick; every one is required, whatever the evidence rule. */
  readonly checklist?: readonly WorkflowChecklistItem[];
  /** WIB calendar days from activation to the due date; `null` for no due date. */
  readonly due_in_days?: number | null;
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

export type WorkflowRunStatus = "active" | "paused" | "completed" | "failed" | "canceled";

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

/** Why a run or step refuses a command: the `reason` of `422 TRANSITION_REJECTED`. */
export type WorkflowRefusalReason =
  | "RUN_NOT_ACTIVE"
  | "STEP_NOT_CURRENT"
  | "STEP_ACTION_NOT_ALLOWED"
  | "STEP_PROOF_MISSING"
  | "STEP_CHECKLIST_OPEN"
  | "MIGRATION_NOTHING_LEFT"
  | "MIGRATION_TOO_LARGE";

/** A `DomainResult` whose refusal can carry its reason. */
export type WorkflowResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DomainError & { readonly reason?: WorkflowRefusalReason } };

function refused(reason: WorkflowRefusalReason, message: string): WorkflowResult<never> {
  return { ok: false, error: { code: "TRANSITION_REJECTED", message, reason } };
}

export type WorkflowRunStepStatus =
  | "pending"
  | "active"
  | "in_review"
  | "completed"
  | "skipped"
  | "failed"
  | "superseded";

/** Active proof of the current attempt. Ticks are passed apart, never as evidence. */
export type WorkflowStepProof = Extract<TaskEvidence, { readonly kind: "file_revision" | "external_url" }>;

export type WorkflowStepProofState = "ready" | "missing_proof" | "open_checklist";

/**
 * Whether a step may be completed or submitted. Every tick is always required;
 * for the rule `any` a complete, non-empty checklist counts as proof. A
 * `checklist` rule without items has nothing that could prove it. Missing proof
 * is named before open ticks.
 */
export function workflowStepProofState(
  step: Pick<WorkflowStepDefinition, "evidence_rule" | "checklist">,
  checked_item_keys: readonly string[],
  proof: readonly WorkflowStepProof[],
): WorkflowStepProofState {
  const items = step.checklist ?? [];
  const closed = items.every((item) => checked_item_keys.includes(item.key));
  const proven =
    step.evidence_rule === "checklist"
      ? items.length > 0
      : evidenceMatchesRule(step.evidence_rule, proof) || (step.evidence_rule === "any" && items.length > 0 && closed);
  if (!proven) return "missing_proof";
  return closed ? "ready" : "open_checklist";
}

// Who may act on a run (`KP-R1`). `leads_scope` says that the actor is in the
// team or project of the run as a leader now; the role is checked here again.
// These answer the right alone: the state of run and step is judged after it.

function leadsRunScope(actor: Actor, leads_scope: boolean): boolean {
  return actor.role === "owner" || (isLeader(actor) && leads_scope);
}

function isListedApprover(actor: Actor, approver_roles: WorkflowStepDefinition["approver_roles"]): boolean {
  return approver_roles.some((role) => role === actor.role);
}

/** Approve or return: the `owner` always, otherwise a listed scope leader who did not submit the step. */
export function canDecideWorkflowStep(
  actor: Actor,
  step: {
    readonly leads_scope: boolean;
    readonly approver_roles: WorkflowStepDefinition["approver_roles"];
    readonly submitted_by: string | null;
  },
): boolean {
  if (actor.role === "owner") return true;
  return (
    leadsRunScope(actor, step.leads_scope) &&
    isListedApprover(actor, step.approver_roles) &&
    step.submitted_by !== actor.id
  );
}

/** Skip: the `owner`, otherwise a scope leader, who on a step with approval is also listed and not its person. */
export function canSkipWorkflowStep(
  actor: Actor,
  step: {
    readonly leads_scope: boolean;
    readonly approver_roles: WorkflowStepDefinition["approver_roles"];
    readonly assignee_id: string;
  },
): boolean {
  if (actor.role === "owner") return true;
  if (!leadsRunScope(actor, step.leads_scope)) return false;
  return (
    step.approver_roles.length === 0 || (isListedApprover(actor, step.approver_roles) && step.assignee_id !== actor.id)
  );
}

/** Rename, pause, resume, cancel, retry or change a step person: the run owner or a scope leader. */
export function canManageWorkflowRun(
  actor: Actor,
  run: { readonly leads_scope: boolean; readonly run_owner_id: string },
): boolean {
  return run.run_owner_id === actor.id || leadsRunScope(actor, run.leads_scope);
}

/** Work on the current step (ticks, proof, complete, submit, fail): its person, the run owner or a scope leader. */
export function canWorkOnWorkflowRun(
  actor: Actor,
  run: {
    readonly leads_scope: boolean;
    readonly run_owner_id: string;
    /** The person of the current step; `null` when the run has none. */
    readonly current_assignee_id: string | null;
  },
): boolean {
  return run.current_assignee_id === actor.id || canManageWorkflowRun(actor, run);
}

export interface WorkflowStepWork {
  readonly run_status: WorkflowRunStatus;
  readonly step_status: WorkflowRunStepStatus;
  readonly step: Pick<WorkflowStepDefinition, "evidence_rule" | "checklist" | "approver_roles">;
  readonly checked_item_keys: readonly string[];
  readonly proof: readonly WorkflowStepProof[];
}

function finishWork<S extends "completed" | "in_review">(
  work: WorkflowStepWork,
  allowed: boolean,
  next: S,
): WorkflowResult<S> {
  if (work.run_status !== "active") {
    return refused("RUN_NOT_ACTIVE", `A ${work.run_status} workflow run takes no work.`);
  }
  if (work.step_status !== "active") {
    return refused("STEP_NOT_CURRENT", `A step that is ${work.step_status} takes no work.`);
  }
  if (!allowed) {
    return refused(
      "STEP_ACTION_NOT_ALLOWED",
      next === "completed" ? "A step with approval is submitted, not completed." : "A step without approval is completed, not submitted.",
    );
  }
  switch (workflowStepProofState(work.step, work.checked_item_keys, work.proof)) {
    case "missing_proof":
      return refused("STEP_PROOF_MISSING", `The step requires ${work.step.evidence_rule} evidence.`);
    case "open_checklist":
      return refused("STEP_CHECKLIST_OPEN", "Every checklist item must be ticked first.");
    case "ready":
      return { ok: true, value: next };
  }
}

/** `active` → `completed`, only on a step without approval and with its proof ready. */
export function completeWorkflowStep(work: WorkflowStepWork): WorkflowResult<"completed"> {
  return finishWork(work, work.step.approver_roles.length === 0, "completed");
}

/** `active` → `in_review`, only on a step with approval and with its proof ready. */
export function submitWorkflowStep(work: WorkflowStepWork): WorkflowResult<"in_review"> {
  return finishWork(work, work.step.approver_roles.length > 0, "in_review");
}

/** The step that becomes current next: the first `pending` one by position, `null` when none is left. */
export function nextWorkflowStep<S extends { readonly status: WorkflowRunStepStatus; readonly position: number }>(
  steps: readonly S[],
): S | null {
  return steps
    .filter((step) => step.status === "pending")
    .reduce<S | null>((first, step) => (first === null || step.position < first.position ? step : first), null);
}

const UNFINISHED_RUN = ["active", "paused", "failed"] as const satisfies readonly WorkflowRunStatus[];

/** The run statuses that take each command on the run itself (Register C). */
export const WORKFLOW_RUN_COMMAND_STATUSES = {
  rename: UNFINISHED_RUN,
  change_owner: UNFINISHED_RUN,
  pause: ["active"],
  resume: ["paused"],
  cancel: UNFINISHED_RUN,
  migrate: ["active"],
} as const satisfies Record<string, readonly WorkflowRunStatus[]>;
export type WorkflowRunCommandName = keyof typeof WORKFLOW_RUN_COMMAND_STATUSES;

/**
 * The statuses of run and step that take each command on a step. `work` is what
 * its person does: ticks, proof and failing; `complete` and `submit` ask for
 * more. A step that failed made its run `failed` too, so only a retry of that
 * step and `cancel` lead out of there.
 */
export const WORKFLOW_STEP_COMMAND_STATUSES = {
  work: { run: ["active"], step: ["active"] },
  approve: { run: ["active"], step: ["in_review"] },
  return: { run: ["active"], step: ["in_review"] },
  skip: { run: ["active"], step: ["active"] },
  retry: { run: ["active", "failed"], step: ["failed"] },
  change_person: { run: UNFINISHED_RUN, step: ["pending", "active", "in_review", "failed"] },
} as const satisfies Record<string, { run: readonly WorkflowRunStatus[]; step: readonly WorkflowRunStepStatus[] }>;
export type WorkflowStepCommandName = keyof typeof WORKFLOW_STEP_COMMAND_STATUSES;

const isOneOf = (values: readonly string[], value: string): boolean => values.includes(value);

/** Why a run of this status refuses the command; `null` when it takes it. */
export function workflowRunCommandRefusal(command: WorkflowRunCommandName, run_status: WorkflowRunStatus): WorkflowRefusalReason | null {
  return isOneOf(WORKFLOW_RUN_COMMAND_STATUSES[command], run_status) ? null : "RUN_NOT_ACTIVE";
}

/**
 * Why a step refuses the command; `null` when it takes it. The run comes first.
 * Work needs the `active` step; any other command is one the current step does
 * not take now, or one for a step that is not current.
 */
export function workflowStepCommandRefusal(
  command: WorkflowStepCommandName,
  run_status: WorkflowRunStatus,
  step_status: WorkflowRunStepStatus,
): WorkflowRefusalReason | null {
  const { run, step } = WORKFLOW_STEP_COMMAND_STATUSES[command];
  if (!isOneOf(run, run_status)) return "RUN_NOT_ACTIVE";
  if (isOneOf(step, step_status)) return null;
  const isCurrent = isOneOf(["active", "in_review", "failed"], step_status);
  return command === "change_person" || (command !== "work" && isCurrent) ? "STEP_ACTION_NOT_ALLOWED" : "STEP_NOT_CURRENT";
}

export interface CurrentStepPerson {
  readonly assignee_id: string;
  /** Neither the person nor the run owner can act: shown as "Needs reassignment". */
  readonly needs_reassignment: boolean;
}

/**
 * The person of a step that becomes current (`KP-R4`): its own, otherwise the
 * run owner. When neither can act it keeps its person and is marked.
 * `can_act` says whether a person is active and reads the scope now.
 */
export function currentStepPerson(
  assignee_id: string,
  run_owner_id: string,
  can_act: (user_id: string) => boolean,
): CurrentStepPerson {
  if (can_act(assignee_id)) return { assignee_id, needs_reassignment: false };
  if (can_act(run_owner_id)) return { assignee_id: run_owner_id, needs_reassignment: false };
  return { assignee_id, needs_reassignment: true };
}

/** The due date of a step that becomes current: WIB calendar days from its activation. */
export function activationDueDate(due_in_days: number | null, activated_at: Instant): CalendarDate | null {
  return due_in_days === null ? null : addCalendarDays(toWibCalendarDate(activated_at), due_in_days);
}

/**
 * Resuming moves the due date of the current step by the WIB calendar days the
 * run was paused, and never earlier when the two clocks disagree.
 */
export function resumeDueDate(due_on: CalendarDate | null, paused_at: Instant, resumed_at: Instant): CalendarDate | null {
  if (due_on === null) return null;
  const pausedDays = calendarDaysBetween(toWibCalendarDate(paused_at), toWibCalendarDate(resumed_at));
  return addCalendarDays(due_on, Math.max(pausedDays, 0));
}

/** Existing step rows one migration may change; new rows are counted apart (Register C). */
export const MAX_MIGRATED_STEP_ROWS = 49;

export interface WorkflowRunStep {
  readonly id: string;
  readonly step_key: string;
  readonly position: number;
  readonly status: WorkflowRunStepStatus;
  readonly attempt: number;
  readonly assignee_id: string;
}

export interface AddedWorkflowRunStep {
  readonly step_key: string;
  readonly position: number;
  readonly status: "active" | "pending";
  readonly attempt: 1;
  readonly assignee_id: string;
}

export interface WorkflowMigrationPlan {
  readonly from_version: number;
  readonly to_version: number;
  /** Open rows that become `superseded`; position, attempt and person stay. */
  readonly superseded_ids: readonly string[];
  /** Finished rows that take another position and change nothing else. */
  readonly repositioned: readonly { readonly id: string; readonly position: number }[];
  /** New rows by position; exactly one is `active`. */
  readonly added: readonly AddedWorkflowRunStep[];
  /** The added row that becomes current. */
  readonly current: CurrentStepPerson & { readonly step_key: string };
}

export interface WorkflowMigrationInput {
  readonly run: Pick<WorkflowRun, "workflow_id" | "pinned_version" | "status">;
  readonly run_owner_id: string;
  readonly steps: readonly WorkflowRunStep[];
  readonly target: WorkflowVersion;
  readonly can_act: (user_id: string) => boolean;
}

/**
 * What moving a run to `target` does to its step rows, matched by step key.
 * Finished steps keep status, text and proof, also when the new version lacks
 * their key. Rows an earlier migration superseded are ignored. The right and
 * the reason are the matter of `migrateWorkflowRun`.
 */
export function planWorkflowMigration(input: WorkflowMigrationInput): WorkflowResult<WorkflowMigrationPlan> {
  const { run, run_owner_id, target, can_act } = input;
  if (target.workflow_id !== run.workflow_id || target.version <= run.pinned_version) {
    return transitionRejected("A run can only migrate to a newer version of its own workflow.");
  }
  if (run.status !== "active") {
    return refused("RUN_NOT_ACTIVE", `A ${run.status} workflow run cannot be migrated.`);
  }

  const live = input.steps.filter((step) => step.status !== "superseded");
  const finished = live.filter((step) => step.status === "completed" || step.status === "skipped");
  const open = live.filter((step) => !finished.includes(step));
  const finishedKeys = new Set(finished.map((step) => step.step_key));
  const personByKey = new Map(open.map((step) => [step.step_key, step.assignee_id]));
  const positionByKey = new Map(target.steps.map((step, index) => [step.key, index + 1]));

  const [first, ...later] = target.steps
    .filter((step) => !finishedKeys.has(step.key))
    .map((step) => ({
      step_key: step.key,
      position: positionByKey.get(step.key) as number,
      attempt: 1 as const,
      assignee_id: personByKey.get(step.key) ?? run_owner_id,
    }));
  if (first === undefined) {
    return refused("MIGRATION_NOTHING_LEFT", "Every step of the new version is already finished.");
  }

  const repositioned = finished.flatMap((step) => {
    const position = positionByKey.get(step.step_key) ?? step.position;
    return position === step.position ? [] : [{ id: step.id, position }];
  });
  if (open.length + repositioned.length > MAX_MIGRATED_STEP_ROWS) {
    return refused("MIGRATION_TOO_LARGE", `A migration can change at most ${MAX_MIGRATED_STEP_ROWS} existing steps.`);
  }

  const person = currentStepPerson(first.assignee_id, run_owner_id, can_act);
  return {
    ok: true,
    value: {
      from_version: run.pinned_version,
      to_version: target.version,
      superseded_ids: open.map((step) => step.id),
      repositioned,
      added: [
        { ...first, status: "active", assignee_id: person.assignee_id },
        ...later.map((step) => ({ ...step, status: "pending" as const })),
      ],
      current: { step_key: first.step_key, ...person },
    },
  };
}
