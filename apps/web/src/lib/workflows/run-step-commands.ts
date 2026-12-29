import {
  WORKFLOW_STEP_COMMAND_STATUSES,
  activationDueDate,
  currentStepPerson,
  epochMsToInstant,
  nextWorkflowStep,
  workflowStepCommandRefusal,
  type WorkflowRefusalReason,
  type WorkflowStepCommandName,
} from "@dotteam/shared";
import {
  workflowRunAssigneeRequestSchema,
  workflowRunChecksRequestSchema,
  workflowRunEvidenceRequestSchema,
  workflowRunStepTransitionRequestSchema,
  workflowRunWithdrawRequestSchema,
} from "@dotteam/shared/contracts/workflow-runs";
import type { WorkflowStep } from "@dotteam/shared/contracts/workflows";
import { sql } from "drizzle-orm";
import type { GuardedChildStatement } from "../../db/guarded-columns";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { readScopedRows } from "../coordination/scoped-statements";
import type { GuardedUpdateCommandStep } from "../guarded-mutation";
import { visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";
import { scopeLedSql } from "../permissions/scope-visibility-sql";
import { fieldError, parseCommandRequest } from "../updates/update-request";
import {
  WORKFLOW_RUN_OPERATIONS,
  changeRun,
  guardId,
  invalid,
  rejected,
  runEvent,
  runFailedAlert,
  runRow,
  stepAlert,
  stepRow,
  type RunChange,
  type WorkflowRunCommand,
  type WorkflowRunOutcome,
  type WorkflowRunRefusal,
} from "./run-commands";
import type { RunRows, RunStepRow } from "./run-read";

// The commands on the steps of a run (TASK-140, TASK-207, `KP-R1`, `KP-R4`,
// `KP-R6`, Register C). The work on the current step: its ticks, its proof, and
// `complete`, `submit` or `fail`. The step person, the run owner and a scope
// leader may do it, and only on the `active` step of an `active` run in an open
// project. Approving, returning and skipping are for those who may judge the
// step; a retry and a new person for the run owner and a scope leader. Each
// right is asked again inside the write.

export const RUN_CHECK_UNKNOWN_MESSAGE = "This step has no such item.";

/** Most people a submitted step alerts (`KP-R6`). */
const REVIEWERS_MAX = 10;

export interface WorkflowRunStepCommand extends WorkflowRunCommand {
  /** The step id of the path. */
  stepId: string;
}
export interface WorkflowRunEvidenceCommand extends WorkflowRunCommand {
  /** The proof id of the path. */
  evidenceId: string;
}

/** What the first row of every command here asks, in the order of `KP-R2`. */
const WORK_CONDITIONS: readonly GuardedRootCondition[] = [
  { kind: "actor_reads_scope" },
  { kind: "actor_works_on_run" },
  { kind: "scope_open" },
  { kind: "run_accepts_work" },
];
/** On the run row, so that a halted run is told apart from a step that is not current. */
const RUN_IS_ACTIVE: readonly GuardedRootCondition[] = [{ kind: "row_in_statuses", statuses: ["active"] }];

/** An alert about a step for its person; nobody is told what they did themselves (`KP-R6`). */
const alertUnlessActor = (
  kind: "workflow_step_assigned" | "workflow_step_returned",
  stepId: string,
  personId: string,
  actorId: string,
): GuardedChildStatement<"workflow_run">[] => (personId === actorId ? [] : [stepAlert(kind, stepId, personId)]);

const stepOf = ({ steps }: RunRows, stepId: string): RunStepRow | undefined => steps.find(({ id }) => id === stepId);

// ---------------------------------------------------------------------------
// Ticks and proof
// ---------------------------------------------------------------------------

/** `PUT .../steps/:stepId/checks`: exactly these items are ticked; an item that stays ticked keeps its person. */
export function setStepChecks(d1: D1Database, command: WorkflowRunStepCommand): Promise<WorkflowRunOutcome> {
  const { stepId } = command;
  return changeRun(d1, command, { stepId }, parseCommandRequest(command, workflowRunChecksRequestSchema), (rows, request) => {
    const step = stepOf(rows, stepId);
    if (step === undefined) {
      return null;
    }
    const { checkedItemKeys, expectedVersion } = request;
    const items = (JSON.parse(step.checklist_json) as WorkflowStep["checklist"]).map(({ key }) => key);
    const ticked = rows.checks
      .filter((tick) => tick.run_step_id === step.id && tick.attempt === step.attempt)
      .map(({ item_key }) => item_key);
    const children: GuardedChildStatement<"workflow_run_step">[] = [
      ...ticked
        .filter((key) => !checkedItemKeys.includes(key))
        .map((key) => ({ kind: "delete" as const, table: "workflow_run_step_check" as const, where: { item_key: key } })),
      ...checkedItemKeys
        .filter((key) => items.includes(key) && !ticked.includes(key))
        .map((key) => ({ kind: "insert" as const, table: "workflow_run_step_check" as const, values: { item_key: key } })),
    ];
    const unchanged = children.length === 0;
    return {
      operation: WORKFLOW_RUN_OPERATIONS.checksChanged,
      steps: [
        // The guard judges only a row that changes; an unchanged list is judged and never written.
        stepRow(step, { changes: unchanged ? { attempt: step.attempt } : {}, children, rootConditions: WORK_CONDITIONS }),
        runRow(rows, expectedVersion, { children: [runEvent("step_checks_changed", step.id)], rootConditions: RUN_IS_ACTIVE }),
      ],
      unchanged,
      problem: checkedItemKeys.every((key) => items.includes(key))
        ? null
        : invalid(fieldError("checkedItemKeys", RUN_CHECK_UNKNOWN_MESSAGE)),
    };
  });
}

/** `POST .../steps/:stepId/evidence`: a link, or a live file that the actor uploaded. */
export function addStepEvidence(d1: D1Database, command: WorkflowRunStepCommand): Promise<WorkflowRunOutcome> {
  const { stepId } = command;
  return changeRun(d1, command, { stepId }, parseCommandRequest(command, workflowRunEvidenceRequestSchema), (rows, request) => {
    const step = stepOf(rows, stepId);
    if (step === undefined) {
      return null;
    }
    const { kind, label = "", expectedVersion } = request;
    const fileRevisionId = kind === "file_revision" ? guardId(request.fileRevisionId) : null;
    return {
      operation: WORKFLOW_RUN_OPERATIONS.evidenceAdded,
      steps: [
        stepRow(step, {
          changes: {},
          children: [
            {
              kind: "insert",
              table: "workflow_step_evidence",
              values: {
                id: crypto.randomUUID(),
                kind,
                file_revision_id: fileRevisionId,
                url: kind === "external_url" ? request.url : null,
                label,
              },
            },
          ],
          rootConditions: [
            ...WORK_CONDITIONS,
            ...(fileRevisionId === null ? [] : [{ kind: "file_revision_linkable" as const, fileRevisionId }]),
            { kind: "below_limit", list: "step_evidence" },
          ],
        }),
        runRow(rows, expectedVersion, { children: [runEvent("step_evidence_added", step.id)], rootConditions: RUN_IS_ACTIVE }),
      ],
    };
  });
}

/** `POST .../evidence/:evidenceId/withdraw`: proof of the current attempt; it stays readable and proves nothing. */
export function withdrawEvidence(d1: D1Database, command: WorkflowRunEvidenceCommand): Promise<WorkflowRunOutcome> {
  const { evidenceId, actorId } = command;
  return changeRun(d1, command, { evidenceId }, parseCommandRequest(command, workflowRunWithdrawRequestSchema), (rows, request) => {
    const proof = rows.evidence.find(({ id }) => id === evidenceId);
    if (proof === undefined) {
      return null;
    }
    return {
      operation: WORKFLOW_RUN_OPERATIONS.evidenceWithdrawn,
      steps: [
        {
          resourceTable: "workflow_step_evidence",
          resourceId: proof.id,
          expectedVersion: proof.version,
          changes: { status: "withdrawn", withdrawn_at: epochMsToInstant(Date.now()), withdrawn_by_user_id: actorId },
          rootConditions: WORK_CONDITIONS,
        },
        runRow(rows, request.expectedVersion, {
          children: [runEvent("step_evidence_withdrawn", proof.run_step_id)],
          rootConditions: RUN_IS_ACTIVE,
        }),
      ],
      unchanged: proof.status === "withdrawn",
    };
  });
}

// ---------------------------------------------------------------------------
// Complete and submit
// ---------------------------------------------------------------------------

const PROOF_IS_READY: readonly GuardedRootCondition[] = [{ kind: "step_evidence_present" }, { kind: "step_checklist_closed" }];

type StepChanges = GuardedUpdateCommandStep<"workflow_run_step">["changes"];

interface FinishedStep {
  operation: string;
  /** What the step gets besides the stamps of its end. */
  changes: StepChanges;
  rootConditions: readonly GuardedRootCondition[];
  event: GuardedChildStatement<"workflow_run">;
  problem: WorkflowRunRefusal | null;
}

/** The step ends as `completed` or `skipped`, and the next one becomes current or the run ends. */
function finishChange(rows: RunRows, step: RunStepRow, actorId: string, expectedVersion: number, finished: FinishedStep): RunChange {
  const { run, steps } = rows;
  const { operation, event, problem } = finished;
  const now = epochMsToInstant(Date.now());
  const ended = stepRow(step, {
    changes: { ...finished.changes, state_version: step.version + 1, finished_at: now, finished_by_user_id: actorId },
    rootConditions: finished.rootConditions,
  });
  // The step itself is `pending` only when the command is refused.
  const next = nextWorkflowStep(steps.filter(({ id }) => id !== step.id));
  if (next === null) {
    return {
      operation,
      problem,
      steps: [
        ended,
        runRow(rows, expectedVersion, {
          changes: { status: "completed", finished_at: now },
          startsState: true,
          children: [event],
          rootConditions: RUN_IS_ACTIVE,
        }),
      ],
    };
  }
  const able = new Set([
    ...(next.assignee_can_act === 1 ? [next.assignee_id] : []),
    ...(run.owner_can_act === 1 ? [run.owner_id] : []),
  ]);
  const { assignee_id: personId, needs_reassignment: nobody } = currentStepPerson(next.assignee_id, run.owner_id, (id) => able.has(id));
  return {
    operation,
    problem,
    steps: [
      ended,
      stepRow(next, {
        changes: {
          status: "active",
          state_version: next.version + 1,
          activated_at: now,
          due_on: activationDueDate(next.due_in_days, now),
          ...(personId === next.assignee_id ? {} : { assignee_user_id: personId }),
        },
        rootConditions: nobody ? [] : [{ kind: "scope_members_eligible", userIds: [personId] }],
      }),
      runRow(rows, expectedVersion, {
        children: [event, ...alertUnlessActor("workflow_step_assigned", next.id, personId, actorId)],
        rootConditions: RUN_IS_ACTIVE,
      }),
    ],
    picksPerson: !nobody,
  };
}

const completeChange = (rows: RunRows, step: RunStepRow, actorId: string, expectedVersion: number, allowed: boolean): RunChange =>
  finishChange(rows, step, actorId, expectedVersion, {
    operation: WORKFLOW_RUN_OPERATIONS.stepCompleted,
    changes: { status: "completed" },
    rootConditions: [...WORK_CONDITIONS, ...(allowed ? PROOF_IS_READY : [])],
    event: runEvent("step_completed", step.id),
    problem: allowed ? null : rejected("stepActionNotAllowed"),
  });

/** Whom a submitted step alerts: listed leaders of the scope by name, or the `owner` when there is none; never the submitter. */
async function reviewersOf(d1: D1Database, runId: string, step: RunStepRow, submitterId: string): Promise<string[]> {
  const leads = visibilitySqlToDrizzle(scopeLedSql("run", { sql: `"leader"."user_id"`, params: [] }, "lead"));
  const withRole = (rolesJson: string) => sql`SELECT "leader"."user_id" AS "id" FROM "workflow_run" AS "run"
      INNER JOIN "member" AS "leader" ON "leader"."role" IN (SELECT "listed"."value" FROM json_each(${rolesJson}) AS "listed")
      INNER JOIN "user" AS "account" ON "account"."id" = "leader"."user_id"
      WHERE "run"."id" = ${runId} AND "leader"."user_id" <> ${submitterId} AND ${leads}
      ORDER BY "account"."name", "account"."id" LIMIT ${REVIEWERS_MAX}`;
  const [listed, owners] = await readScopedRows<[{ id: string }[], { id: string }[]]>(d1, [
    withRole(step.approver_roles_json),
    withRole(JSON.stringify(["owner"])),
  ]);
  return (listed.length > 0 ? listed : owners).map(({ id }) => id);
}

/** The step waits for a decision. */
async function submitChange(
  d1: D1Database,
  rows: RunRows,
  step: RunStepRow,
  actorId: string,
  expectedVersion: number,
  allowed: boolean,
): Promise<RunChange> {
  const reviewers = await reviewersOf(d1, rows.run.id, step, actorId);
  return {
    operation: WORKFLOW_RUN_OPERATIONS.stepSubmitted,
    steps: [
      stepRow(step, {
        changes: {
          status: "in_review",
          state_version: step.version + 1,
          submitted_at: epochMsToInstant(Date.now()),
          submitted_by_user_id: actorId,
        },
        rootConditions: [...WORK_CONDITIONS, ...(allowed ? PROOF_IS_READY : [])],
      }),
      runRow(rows, expectedVersion, {
        children: [
          runEvent("step_submitted", step.id),
          ...reviewers.map((id) => stepAlert("workflow_step_review_requested", step.id, id)),
        ],
        rootConditions: RUN_IS_ACTIVE,
      }),
    ],
    problem: allowed ? null : rejected("stepActionNotAllowed"),
  };
}

// ---------------------------------------------------------------------------
// Approve, return, fail, retry, skip and another person
// ---------------------------------------------------------------------------

const REFUSALS: Partial<Record<WorkflowRefusalReason, WorkflowRunRefusal>> = {
  STEP_NOT_CURRENT: rejected("stepNotCurrent"),
  STEP_ACTION_NOT_ALLOWED: rejected("stepActionNotAllowed"),
};

/**
 * What a command that is no work on the step asks of it. A step in another
 * status is refused after the version (`problem`); the guard asks for the right
 * status only when it was there, so it can name a run that takes no command.
 */
function askStep(command: Exclude<WorkflowStepCommandName, "work">, right: GuardedRootCondition, { run }: RunRows, step: RunStepRow) {
  const reason = workflowStepCommandRefusal(command, run.status, step.status);
  const statuses = WORKFLOW_STEP_COMMAND_STATUSES[command];
  return {
    rootConditions: [
      { kind: "actor_reads_scope" },
      right,
      { kind: "scope_open" },
      ...(reason === null ? [{ kind: "row_in_statuses" as const, statuses: statuses.step }] : []),
    ] satisfies GuardedRootCondition[],
    ofRun: [{ kind: "row_in_statuses", statuses: statuses.run }] satisfies GuardedRootCondition[],
    // A run that is not active is refused by its own row before this is asked.
    problem: reason === null ? null : (REFUSALS[reason] ?? null),
  };
}

/** The step in review is approved by the actor and ends. */
const approveChange = (rows: RunRows, step: RunStepRow, actorId: string, expectedVersion: number): RunChange =>
  finishChange(rows, step, actorId, expectedVersion, {
    ...askStep("approve", { kind: "actor_decides_step" }, rows, step),
    operation: WORKFLOW_RUN_OPERATIONS.stepApproved,
    changes: { status: "completed", approved_by_user_id: actorId },
    event: runEvent("step_approved", step.id),
  });

/** The step ends without its work. */
const skipChange = (rows: RunRows, step: RunStepRow, actorId: string, expectedVersion: number, reason: string): RunChange =>
  finishChange(rows, step, actorId, expectedVersion, {
    ...askStep("skip", { kind: "actor_skips_step" }, rows, step),
    operation: WORKFLOW_RUN_OPERATIONS.stepSkipped,
    changes: { status: "skipped", skip_reason: reason },
    event: runEvent("step_skipped", step.id, reason),
  });

/** The step is `active` again with its attempt, proof, ticks and due date; who submitted it stays in the history. */
function returnChange(rows: RunRows, step: RunStepRow, actorId: string, expectedVersion: number, reason: string): RunChange {
  const { rootConditions, ofRun, problem } = askStep("return", { kind: "actor_decides_step" }, rows, step);
  return {
    operation: WORKFLOW_RUN_OPERATIONS.stepReturned,
    steps: [
      stepRow(step, {
        changes: { status: "active", state_version: step.version + 1, submitted_at: null, submitted_by_user_id: null },
        rootConditions,
      }),
      runRow(rows, expectedVersion, {
        children: [
          runEvent("step_returned", step.id, reason),
          ...alertUnlessActor("workflow_step_returned", step.id, step.assignee_id, actorId),
        ],
        rootConditions: ofRun,
      }),
    ],
    problem,
  };
}

/** The step and its run are `failed` until a retry. */
const failChange = (rows: RunRows, step: RunStepRow, actorId: string, expectedVersion: number, reason: string): RunChange => ({
  operation: WORKFLOW_RUN_OPERATIONS.stepFailed,
  steps: [
    stepRow(step, { changes: { status: "failed", state_version: step.version + 1 }, rootConditions: WORK_CONDITIONS }),
    runRow(rows, expectedVersion, {
      changes: { status: "failed" },
      startsState: true,
      children: [runEvent("step_failed", step.id, reason), ...(rows.run.owner_id === actorId ? [] : [runFailedAlert(rows.run.owner_id)])],
      rootConditions: RUN_IS_ACTIVE,
    }),
  ],
});

/** The next attempt, without proof or ticks and due from today; those of the earlier ones stay readable. */
function retryChange(rows: RunRows, step: RunStepRow, actorId: string, expectedVersion: number): RunChange {
  const { rootConditions, ofRun, problem } = askStep("retry", { kind: "actor_manages_run" }, rows, step);
  const now = epochMsToInstant(Date.now());
  return {
    operation: WORKFLOW_RUN_OPERATIONS.stepRetried,
    steps: [
      stepRow(step, {
        changes: {
          status: "active",
          state_version: step.version + 1,
          attempt: step.attempt + 1,
          activated_at: now,
          due_on: activationDueDate(step.due_in_days, now),
        },
        rootConditions,
      }),
      runRow(rows, expectedVersion, {
        changes: { status: "active" },
        startsState: true,
        children: [
          runEvent("step_retried", step.id),
          ...alertUnlessActor("workflow_step_assigned", step.id, step.assignee_id, actorId),
        ],
        rootConditions: ofRun,
      }),
    ],
    problem,
  };
}

/** `PUT .../steps/:stepId/assignee`: another active reader of the scope works on an open step. */
export function changeStepPerson(d1: D1Database, command: WorkflowRunStepCommand): Promise<WorkflowRunOutcome> {
  const { stepId, actorId } = command;
  return changeRun(d1, command, { stepId }, parseCommandRequest(command, workflowRunAssigneeRequestSchema), (rows, request) => {
    const step = stepOf(rows, stepId);
    if (step === undefined) {
      return null;
    }
    const personId = guardId(request.userId);
    const { rootConditions, ofRun, problem } = askStep("change_person", { kind: "actor_manages_run" }, rows, step);
    return {
      operation: WORKFLOW_RUN_OPERATIONS.stepPersonChanged,
      steps: [
        stepRow(step, {
          // Whoever is asked to review the step still is, so in review its state goes on (`KP-R6`).
          changes: { assignee_user_id: personId, ...(step.status === "in_review" ? {} : { state_version: step.version + 1 }) },
          // The state comes before the person, so a step that takes nobody says so first.
          rootConditions: [...rootConditions, ...(problem === null ? [{ kind: "scope_members_eligible" as const, userIds: [personId] }] : [])],
        }),
        runRow(rows, request.expectedVersion, {
          children: [
            runEvent("step_person_changed", step.id),
            ...(step.status === "active" ? alertUnlessActor("workflow_step_assigned", step.id, personId, actorId) : []),
          ],
          rootConditions: ofRun,
        }),
      ],
      unchanged: personId === step.assignee_id,
      problem,
      personField: "userId",
    };
  });
}

/** `POST .../steps/:stepId/transitions`: the actions on the current step (Register C). */
export function transitionStep(d1: D1Database, command: WorkflowRunStepCommand): Promise<WorkflowRunOutcome> {
  const { stepId, actorId } = command;
  return changeRun(d1, command, { stepId }, parseCommandRequest(command, workflowRunStepTransitionRequestSchema), (rows, request) => {
    const step = stepOf(rows, stepId);
    if (step === undefined) {
      return null;
    }
    const { expectedVersion } = request;
    const needsApproval = step.approver_roles_json !== "[]";
    switch (request.action) {
      case "complete":
        return completeChange(rows, step, actorId, expectedVersion, !needsApproval);
      case "submit":
        return submitChange(d1, rows, step, actorId, expectedVersion, needsApproval);
      case "approve":
        return approveChange(rows, step, actorId, expectedVersion);
      case "return":
        return returnChange(rows, step, actorId, expectedVersion, request.reason);
      case "fail":
        return failChange(rows, step, actorId, expectedVersion, request.reason);
      case "retry":
        return retryChange(rows, step, actorId, expectedVersion);
      case "skip":
        return skipChange(rows, step, actorId, expectedVersion, request.reason);
    }
  });
}
