import {
  canDecideWorkflowStep,
  canManageWorkflowRun,
  canSkipWorkflowStep,
  canWorkOnWorkflowRun,
  completeWorkflowStep,
  submitWorkflowStep,
  workflowRunCommandRefusal,
  workflowStepCommandRefusal,
  type Actor,
  type WorkflowResult,
  type WorkflowRunCommandName,
  type WorkflowStepCommandName,
  type WorkflowStepWork,
} from "@dotteam/shared";
import {
  WORKFLOW_RUN_BLOCKED_REASONS,
  WORKFLOW_RUN_CURRENT_STEP_STATUSES,
  type WorkflowRunAction,
  type WorkflowRunActions,
  type WorkflowRunStepActions,
} from "@dotteam/shared/contracts/workflow-runs";
import type { WorkflowStep } from "@dotteam/shared/contracts/workflows";
import type { RunRows, RunStepRow } from "./run-read";

// What a reader of a run may do now (TASK-140, TASK-207, `KP-R1`, Register C): the
// `allowedActions` of its detail. The rights and the state of a step are the
// shared rules of `domain.workflow`; a blocked action names the reason that the
// command itself would answer, in the same order. An action without a right has
// no reason, so its button is absent.

type Reason = NonNullable<WorkflowRunAction["reason"]>;

const BLOCKED = WORKFLOW_RUN_BLOCKED_REASONS;

/** Allowed for somebody who has the right, unless `reason` says what stands in the way. */
const action = (right: boolean, reason: Reason | null): WorkflowRunAction => ({
  allowed: right && reason === null,
  reason: right ? reason : null,
});

/** The shared rules of a run read none of its own capabilities. */
const actorOf = (actorId: string, { run }: RunRows): Actor => ({ id: actorId, role: run.actor_role, capabilities: [] });

/** The one step of a run that is `active`, `in_review` or `failed`. */
export const isCurrentStep = ({ status }: RunStepRow): boolean => (WORKFLOW_RUN_CURRENT_STEP_STATUSES as readonly string[]).includes(status);

const rolesOf = (step: RunStepRow) => JSON.parse(step.approver_roles_json) as WorkflowStep["approverRoles"];

/** The run is in a project that is `completed`, `canceled` or archived. */
export const isProjectClosed = ({ run }: RunRows): boolean => run.project_id !== null && run.project_open !== 1;

export function runActions(actorId: string, rows: RunRows): WorkflowRunActions {
  const { run } = rows;
  const leads = run.actor_leads === 1;
  const manages = canManageWorkflowRun(actorOf(actorId, rows), { leads_scope: leads, run_owner_id: run.owner_id });
  const refusal = (command: WorkflowRunCommandName): Reason | null =>
    isProjectClosed(rows) ? BLOCKED.projectClosed : workflowRunCommandRefusal(command, run.status);
  // Without a newer version there is nothing to move to, which is no refusal.
  const canMove = leads && run.template_readable === 1 && run.latest_version > run.pinned_version;
  return {
    rename: action(manages, refusal("rename")),
    changeOwner: action(leads, refusal("change_owner")),
    pause: action(manages, refusal("pause")),
    resume: action(manages, refusal("resume")),
    cancel: action(manages, refusal("cancel")),
    migrate: action(canMove, refusal("migrate")),
  };
}

export function stepActions(actorId: string, rows: RunRows, step: RunStepRow): WorkflowRunStepActions {
  const { run, steps } = rows;
  const actor = actorOf(actorId, rows);
  const approver_roles = rolesOf(step);
  const scope = { leads_scope: run.actor_leads === 1, run_owner_id: run.owner_id };
  const manages = canManageWorkflowRun(actor, scope);
  const works = canWorkOnWorkflowRun(actor, { ...scope, current_assignee_id: steps.find(isCurrentStep)?.assignee_id ?? null });

  const closed = isProjectClosed(rows) ? BLOCKED.projectClosed : null;
  const finish = (result: WorkflowResult<unknown>): Reason | null => closed ?? (result.ok ? null : (result.error.reason ?? null));
  const work = stepWork(rows, step);
  const refusal = (command: WorkflowStepCommandName): Reason | null => closed ?? workflowStepCommandRefusal(command, run.status, step.status);

  const reviewed = refusal("approve");
  const judged = { leads_scope: scope.leads_scope, approver_roles };
  const decides = canDecideWorkflowStep(actor, { ...judged, submitted_by: step.submitter_id });
  // A listed leader who submitted the step themselves is told why somebody else decides.
  const ownSubmission =
    !decides && reviewed === null && step.submitter_id === actorId && canDecideWorkflowStep(actor, { ...judged, submitted_by: null });
  const decide = action(decides || ownSubmission, ownSubmission ? BLOCKED.submittedByReader : reviewed);

  const working = action(works, refusal("work"));
  return {
    complete: action(works, finish(completeWorkflowStep(work))),
    submit: action(works, finish(submitWorkflowStep(work))),
    approve: decide,
    return: decide,
    fail: working,
    retry: action(manages, refusal("retry")),
    skip: action(canSkipWorkflowStep(actor, { ...judged, assignee_id: step.assignee_id }), refusal("skip")),
    changePerson: action(manages, refusal("change_person")),
    check: working,
    addEvidence: working,
    withdrawEvidence: working,
  };
}

/** The step with the ticks and the active proof of its current attempt, as the shared rules judge it. */
function stepWork({ run, checks, evidence }: RunRows, step: RunStepRow): WorkflowStepWork {
  const ofAttempt = (row: { run_step_id: string; attempt: number }) => row.run_step_id === step.id && row.attempt === step.attempt;
  return {
    run_status: run.status,
    step_status: step.status,
    step: {
      evidence_rule: step.evidence_rule,
      checklist: JSON.parse(step.checklist_json) as WorkflowStep["checklist"],
      approver_roles: rolesOf(step),
    },
    checked_item_keys: checks.filter(ofAttempt).map(({ item_key }) => item_key),
    proof: evidence
      .filter((row) => ofAttempt(row) && row.status === "active")
      .map((row) =>
        row.kind === "file_revision"
          ? { kind: row.kind, file_revision_id: row.revision_id ?? "", validation_state: "validated" as const }
          : { kind: row.kind, url: row.url ?? "" },
      ),
  };
}
