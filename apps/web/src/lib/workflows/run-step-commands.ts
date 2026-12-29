import { activationDueDate, currentStepPerson, epochMsToInstant, nextWorkflowStep } from "@dotteam/shared";
import {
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
  NOT_FOUND,
  WORKFLOW_RUN_OPERATIONS,
  changeRun,
  guardId,
  invalid,
  rejected,
  runEvent,
  runRow,
  stepAlert,
  type RunChange,
  type WorkflowRunCommand,
  type WorkflowRunOutcome,
} from "./run-commands";
import type { RunRows, RunStepRow } from "./run-read";

// The work on the current step of a run (TASK-140, `KP-R1`, `KP-R4`, `KP-R6`,
// Register C): its ticks, its proof, and `complete` or `submit`. The step
// person, the run owner and a scope leader may do it, and only on the `active`
// step of an `active` run in an open project.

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

const stepRow = (
  step: RunStepRow,
  row: Pick<GuardedUpdateCommandStep<"workflow_run_step">, "changes" | "children" | "rootConditions">,
): GuardedUpdateCommandStep<"workflow_run_step"> => ({
  resourceTable: "workflow_run_step",
  resourceId: step.id,
  expectedVersion: step.version,
  ...row,
});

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

/** The step is `completed`, and the next one becomes current or the run ends. */
function completeChange(rows: RunRows, step: RunStepRow, actorId: string, expectedVersion: number, allowed: boolean): RunChange {
  const { run, steps } = rows;
  const now = epochMsToInstant(Date.now());
  const completed = stepRow(step, {
    changes: { status: "completed", state_version: step.version + 1, finished_at: now, finished_by_user_id: actorId },
    rootConditions: [...WORK_CONDITIONS, ...(allowed ? PROOF_IS_READY : [])],
  });
  const event = runEvent("step_completed", step.id);
  const shared = {
    operation: WORKFLOW_RUN_OPERATIONS.stepCompleted,
    problem: allowed ? null : rejected("stepActionNotAllowed"),
  };
  // The step itself is `pending` only when the guard refuses the command.
  const next = nextWorkflowStep(steps.filter(({ id }) => id !== step.id));
  if (next === null) {
    return {
      ...shared,
      steps: [
        completed,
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
    ...shared,
    steps: [
      completed,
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
        children: [event, ...(personId === actorId ? [] : [stepAlert("workflow_step_assigned", next.id, personId)])],
        rootConditions: RUN_IS_ACTIVE,
      }),
    ],
    picksPerson: !nobody,
  };
}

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

/**
 * `POST .../steps/:stepId/transitions`: `complete` a step without approval or
 * `submit` one with it. The other actions of the contract answer the neutral
 * `404` of an unfinished route until TASK-207.
 */
export async function transitionStep(d1: D1Database, command: WorkflowRunStepCommand): Promise<WorkflowRunOutcome> {
  const { stepId, actorId } = command;
  const parsed = parseCommandRequest(command, workflowRunStepTransitionRequestSchema);
  if (parsed.ok && parsed.request.action !== "complete" && parsed.request.action !== "submit") {
    return NOT_FOUND;
  }
  return changeRun(d1, command, { stepId }, parsed, (rows, { action, expectedVersion }) => {
    const step = stepOf(rows, stepId);
    if (step === undefined) {
      return null;
    }
    const needsApproval = step.approver_roles_json !== "[]";
    return action === "submit"
      ? submitChange(d1, rows, step, actorId, expectedVersion, needsApproval)
      : completeChange(rows, step, actorId, expectedVersion, !needsApproval);
  });
}
