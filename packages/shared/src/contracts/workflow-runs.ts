// Shared workflow run contract (`shared.workflow-contracts`, TASK-195; FR-08,
// AC-10, DEC-023, DEC-028, DEC-040, DEC-041): the limits, statuses, refusal
// reasons, requests and responses of `/api/v1/workflow-runs`. A run belongs to
// one project, team or the organization, is pinned to one template version and
// needs no document. The run row is the lock of its steps, proof and ticks, so
// `expectedVersion` is always the version of the run. Every reader of the
// scope gets the same shape. Web session only.
import { z } from "zod";
import {
  MAX_MIGRATED_STEP_ROWS,
  type WorkflowRefusalReason,
  type WorkflowRunStatus,
  type WorkflowRunStepStatus,
} from "../workflow/index";
import { pageSchema } from "./common";
import { expectedVersionSchema } from "./milestones";
import { calendarDateSchema } from "./projects";
import {
  RESOURCE_SCOPE_NAME_MAX_LENGTH,
  RESOURCE_SCOPE_TYPES,
  resourceScopeIdSchema,
  resourceScopeLabelSchema,
  resourceScopeLine,
  resourceScopeName,
  resourceScopeNote,
  resourceScopeQueryRule,
  resourceScopeSchema,
  resourceScopeSearchTextSchema,
} from "./resource-scope";
import { evidenceUrlSchema, TASK_PROJECT_CLOSED_REASON, taskEvidenceFileSchema, taskPersonSchema } from "./tasks";
import { WORKFLOW_CHECKLIST_ITEMS_MAX, WORKFLOW_STEPS_MAX, workflowKeySchema, workflowStepSchema } from "./workflows";

// ---------------------------------------------------------------------------
// Limits, enums and reasons
// ---------------------------------------------------------------------------

export const WORKFLOW_RUN_STATUSES = [
  "active",
  "paused",
  "completed",
  "failed",
  "canceled",
] as const satisfies readonly WorkflowRunStatus[];
export const WORKFLOW_RUN_STEP_STATUSES = [
  "pending",
  "active",
  "in_review",
  "completed",
  "skipped",
  "failed",
  "superseded",
] as const satisfies readonly WorkflowRunStepStatus[];
/** A run that has not ended has exactly one step in one of these. */
export const WORKFLOW_RUN_CURRENT_STEP_STATUSES = ["active", "in_review", "failed"] as const;
export const WORKFLOW_RUN_EVIDENCE_KINDS = ["file_revision", "external_url"] as const;

export const WORKFLOW_RUN_NAME_MAX_LENGTH = RESOURCE_SCOPE_NAME_MAX_LENGTH;
export const WORKFLOW_RUN_REASON_MAX_LENGTH = 500;
export const WORKFLOW_RUN_EVIDENCE_LABEL_MAX_LENGTH = 200;
/** Active proofs in one attempt of a step. */
export const WORKFLOW_RUN_EVIDENCE_MAX = 20;
/** Existing step rows one move to a new version may change; new rows are counted apart. */
export const WORKFLOW_RUN_MIGRATED_STEPS_MAX = MAX_MIGRATED_STEP_ROWS;

/** `TRANSITION_REJECTED` refinements of a run write (`reason` in the envelope). */
export const WORKFLOW_RUN_REJECTION_REASONS = {
  /** The project is `completed`, `canceled` or archived. */
  projectClosed: TASK_PROJECT_CLOSED_REASON,
  /** The status of the run does not take this command. */
  runNotActive: "RUN_NOT_ACTIVE",
  /** Ticks, proof and withdrawing need the `active` step and its current attempt. */
  stepNotCurrent: "STEP_NOT_CURRENT",
  /** For example `complete` on a step with approval, or a new person for a finished step. */
  stepActionNotAllowed: "STEP_ACTION_NOT_ALLOWED",
  stepProofMissing: "STEP_PROOF_MISSING",
  stepChecklistOpen: "STEP_CHECKLIST_OPEN",
  /** Every step of the new version is finished already. */
  migrationNothingLeft: "MIGRATION_NOTHING_LEFT",
  /** More than `WORKFLOW_RUN_MIGRATED_STEPS_MAX` existing rows would change. */
  migrationTooLarge: "MIGRATION_TOO_LARGE",
} as const satisfies Record<string, WorkflowRefusalReason | typeof TASK_PROJECT_CLOSED_REASON>;
export type WorkflowRunRejectionReason =
  (typeof WORKFLOW_RUN_REJECTION_REASONS)[keyof typeof WORKFLOW_RUN_REJECTION_REASONS];

/** Why a detail shows an action as blocked: a refusal of the state, or a rule of the right the person can be told. */
export const WORKFLOW_RUN_BLOCKED_REASONS = {
  ...WORKFLOW_RUN_REJECTION_REASONS,
  /** The reader submitted the step, so somebody else approves it; the write is `403`. */
  submittedByReader: "STEP_SUBMITTED_BY_READER",
} as const;

/** Kinds of `workflow_run_event`: one event for each command that changed something. */
export const WORKFLOW_RUN_EVENT_KINDS = [
  "run_started",
  "run_renamed",
  "run_owner_changed",
  "run_paused",
  "run_resumed",
  "run_canceled",
  "run_migrated",
  "step_checks_changed",
  "step_evidence_added",
  "step_evidence_withdrawn",
  "step_completed",
  "step_submitted",
  "step_approved",
  "step_returned",
  "step_failed",
  "step_retried",
  "step_skipped",
  "step_person_changed",
] as const;
export type WorkflowRunEventKind = (typeof WORKFLOW_RUN_EVENT_KINDS)[number];
/** The kinds whose command needs a reason; no other event has one. */
export const WORKFLOW_RUN_REASON_EVENT_KINDS = [
  "run_paused",
  "run_canceled",
  "run_migrated",
  "step_returned",
  "step_failed",
  "step_skipped",
] as const satisfies readonly WorkflowRunEventKind[];

// ---------------------------------------------------------------------------
// Shared parts
// ---------------------------------------------------------------------------

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
const versionSchema = z.number().int().min(1);
const positionSchema = z.number().int().min(1).max(WORKFLOW_STEPS_MAX);

const runNameSchema = resourceScopeName("Enter a name.");
const reasonSchema = resourceScopeNote(WORKFLOW_RUN_REASON_MAX_LENGTH, "Enter a reason.");
const templateVersionSchema = z.number("Choose a version.").int("Choose a version.").min(1, "Choose a version.");

function hasDistinctItems(items: readonly string[]): boolean {
  return new Set(items).size === items.length;
}

function isOneOf<Value extends string>(values: readonly Value[], value: string): value is Value {
  return (values as readonly string[]).includes(value);
}

/** What the list and the detail say about a run. */
const runShape = {
  id: z.string().min(1),
  name: z.string().min(1),
  scope: resourceScopeLabelSchema,
  /** The project is closed: everything stays readable and nothing can be written. */
  projectClosed: z.boolean(),
  status: z.enum(WORKFLOW_RUN_STATUSES),
  /** The pinned version and its name, never the draft's; `id` is `null` for a reader who cannot open the template. */
  workflow: z.strictObject({ id: z.string().min(1).nullable(), name: z.string().min(1), version: versionSchema }),
  owner: taskPersonSchema,
  /** The run owner is inactive or cannot read the scope (`KP-R4`). */
  needsReassignment: z.boolean(),
  /** Steps of the pinned version. */
  stepCount: positionSchema,
  updatedAt: utcInstantSchema,
};
const isClosedProjectOnly = ({ projectClosed, scope }: { projectClosed: boolean; scope: { scopeType: string } }) =>
  !projectClosed || scope.scopeType === "project";
const CLOSED_PROJECT_MESSAGE = "Only the run of a project can be in a closed project.";

/** Whether the status of a run and of its current step belong together; a canceled run keeps its steps as they were. */
function currentStepFits(run: string, step: string | undefined): boolean {
  switch (run) {
    case "completed":
      return step === undefined;
    case "canceled":
      return true;
    case "failed":
      return step === "failed";
    default:
      return step === "active" || step === "in_review";
  }
}
const CURRENT_STEP_MESSAGE = "The current step does not fit the status of the run.";

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

/** `open`: `active`, `paused` or `failed` in an open scope; `closed`: ended, or any run of a closed project. */
export const WORKFLOW_RUN_LIST_STATES = ["open", "closed", "all"] as const;
export type WorkflowRunListState = (typeof WORKFLOW_RUN_LIST_STATES)[number];

/** A filter that is on or absent, as it arrives in the URL. */
const switchedOnSchema = z.literal("true", "Use true.").transform(() => true as const);

/**
 * `GET /api/v1/workflow-runs` query (`limit` and `cursor` are read by the
 * shared page request). `person`, `overdue` and `needsPerson` match open runs
 * only. A type without an id means every scope of that type; a hidden or
 * absent project, team or template gives the empty page.
 */
export const workflowRunListQuerySchema = z
  .strictObject({
    state: z.enum(WORKFLOW_RUN_LIST_STATES, "Choose open, closed or all.").default("open"),
    /** The current step is the caller's. */
    person: z.literal("me", "Use me.").optional(),
    scopeType: z.enum(RESOURCE_SCOPE_TYPES, "Choose a scope.").optional(),
    teamId: resourceScopeIdSchema.optional(),
    projectId: resourceScopeIdSchema.optional(),
    workflowId: resourceScopeIdSchema.optional(),
    /** `active` or `failed`, and the current step was due before today (WIB). */
    overdue: switchedOnSchema.optional(),
    /** The run owner or the person of the current step cannot act; for people who lead no scope always the empty page. */
    needsPerson: switchedOnSchema.optional(),
    /** Matches the name of the run. */
    q: resourceScopeSearchTextSchema.optional(),
  })
  .superRefine(resourceScopeQueryRule({ required: false }));
export type WorkflowRunListQueryInput = z.input<typeof workflowRunListQuerySchema>;
export type WorkflowRunListQuery = z.output<typeof workflowRunListQuerySchema>;

export const workflowRunListItemSchema = z
  .strictObject({
    ...runShape,
    /** `null` when no step is left. */
    currentStep: z
      .strictObject({
        id: z.string().min(1),
        position: positionSchema,
        title: z.string().min(1),
        status: z.enum(WORKFLOW_RUN_CURRENT_STEP_STATUSES),
        assignee: taskPersonSchema,
        needsReassignment: z.boolean(),
        dueOn: calendarDateSchema.nullable(),
      })
      .nullable(),
    overdue: z.boolean(),
  })
  .refine(isClosedProjectOnly, CLOSED_PROJECT_MESSAGE)
  .refine(({ status, currentStep }) => currentStepFits(status, currentStep?.status), CURRENT_STEP_MESSAGE)
  .refine(({ currentStep, stepCount }) => currentStep === null || currentStep.position <= stepCount, "The current step is one of the pinned version.")
  .refine(
    ({ overdue, status, projectClosed, currentStep }) =>
      !overdue || (!projectClosed && (status === "active" || status === "failed") && typeof currentStep?.dueOn === "string"),
    "Only an open run with a due date that is not paused is overdue.",
  );
export type WorkflowRunListItem = z.infer<typeof workflowRunListItemSchema>;

/** `GET /api/v1/workflow-runs`: newest change first, then id. */
export const workflowRunListResponseSchema = pageSchema(workflowRunListItemSchema);
export type WorkflowRunListResponse = z.infer<typeof workflowRunListResponseSchema>;

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

/**
 * One action the reader may see. `allowed: false` with a reason is a button
 * that is blocked now; without one the reader has no right to it and the
 * button is absent. The server decides again on every write.
 */
export const workflowRunActionSchema = z
  .strictObject({ allowed: z.boolean(), reason: z.enum(WORKFLOW_RUN_BLOCKED_REASONS).nullable() })
  .refine(({ allowed, reason }) => !allowed || reason === null, "An allowed action has no reason.");
export type WorkflowRunAction = z.infer<typeof workflowRunActionSchema>;

const evidenceShape = {
  id: z.string().min(1),
  attempt: z.number().int().min(1),
  /** Empty when nobody gave one. */
  label: z.string(),
  addedBy: taskPersonSchema,
  createdAt: utcInstantSchema,
  /** Withdrawn proof stays readable and proves nothing. */
  withdrawnAt: utcInstantSchema.nullable(),
};
export const workflowRunEvidenceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...evidenceShape, kind: z.literal("file_revision"), file: taskEvidenceFileSchema }),
  z.strictObject({ ...evidenceShape, kind: z.literal("external_url"), url: evidenceUrlSchema }),
]);
export type WorkflowRunEvidence = z.infer<typeof workflowRunEvidenceSchema>;

export const workflowRunCheckSchema = z.strictObject({
  attempt: z.number().int().min(1),
  itemKey: z.string().min(1),
  checkedBy: taskPersonSchema,
  checkedAt: utcInstantSchema,
});
export type WorkflowRunCheck = z.infer<typeof workflowRunCheckSchema>;

/** Step statuses in which each step action can be allowed. */
const STEP_ACTION_STATUSES = {
  complete: ["active"],
  submit: ["active"],
  approve: ["in_review"],
  return: ["in_review"],
  fail: ["active"],
  retry: ["failed"],
  skip: ["active"],
  changePerson: ["pending", "active", "in_review", "failed"],
  check: ["active"],
  addEvidence: ["active"],
  withdrawEvidence: ["active"],
} as const satisfies Record<string, readonly WorkflowRunStepStatus[]>;
/** Run statuses in which each run action can be allowed (Register C). */
const RUN_ACTION_STATUSES = {
  rename: ["active", "paused", "failed"],
  changeOwner: ["active", "paused", "failed"],
  pause: ["active"],
  resume: ["paused"],
  cancel: ["active", "paused", "failed"],
  migrate: ["active"],
} as const satisfies Record<string, readonly WorkflowRunStatus[]>;

/** Step actions a run takes while it is not `active`. */
const STEP_ACTIONS_OF_HALTED_RUN: Record<Exclude<WorkflowRunStatus, "active">, readonly string[]> = {
  paused: ["changePerson"],
  failed: ["changePerson", "retry"],
  completed: [],
  canceled: [],
};

type Actions = Record<string, { allowed: boolean }>;
const allowedNames = (actions: Actions) => Object.keys(actions).filter((name) => actions[name]!.allowed);
const actionsFit = (actions: Actions, statuses: Record<string, readonly string[]>, status: string) =>
  allowedNames(actions).every((name) => statuses[name]!.includes(status));

/** `withdrawEvidence` covers the proof of the current attempt that is not withdrawn. */
export const workflowRunStepActionsSchema = z.strictObject({
  complete: workflowRunActionSchema,
  submit: workflowRunActionSchema,
  approve: workflowRunActionSchema,
  return: workflowRunActionSchema,
  fail: workflowRunActionSchema,
  retry: workflowRunActionSchema,
  skip: workflowRunActionSchema,
  changePerson: workflowRunActionSchema,
  check: workflowRunActionSchema,
  addEvidence: workflowRunActionSchema,
  withdrawEvidence: workflowRunActionSchema,
});
export type WorkflowRunStepActions = z.infer<typeof workflowRunStepActionsSchema>;
export const workflowRunActionsSchema = z.strictObject({
  rename: workflowRunActionSchema,
  changeOwner: workflowRunActionSchema,
  pause: workflowRunActionSchema,
  resume: workflowRunActionSchema,
  cancel: workflowRunActionSchema,
  migrate: workflowRunActionSchema,
});
export type WorkflowRunActions = z.infer<typeof workflowRunActionsSchema>;

/**
 * One step row with the text its version pinned. A step whose key the pinned
 * version lacks, and every `superseded` one, is `setAside`: readable, not
 * counted, and its position says nothing about the pinned version.
 */
export const workflowRunStepSchema = z
  .strictObject({
    ...workflowStepSchema.shape,
    id: z.string().min(1),
    position: positionSchema,
    status: z.enum(WORKFLOW_RUN_STEP_STATUSES),
    setAside: z.boolean(),
    attempt: z.number().int().min(1),
    assignee: taskPersonSchema,
    /**
     * The person is inactive or cannot read the scope. A later step then goes
     * to the run owner when it becomes current; always `false` once finished
     * or set aside.
     */
    needsReassignment: z.boolean(),
    activatedAt: utcInstantSchema.nullable(),
    dueOn: calendarDateSchema.nullable(),
    submittedBy: taskPersonSchema.nullable(),
    submittedAt: utcInstantSchema.nullable(),
    finishedBy: taskPersonSchema.nullable(),
    finishedAt: utcInstantSchema.nullable(),
    approvedBy: taskPersonSchema.nullable(),
    skipReason: z.string().min(1).nullable(),
    /** Proof and ticks of every attempt; only those of `attempt` count. */
    evidence: z.array(workflowRunEvidenceSchema),
    checks: z.array(workflowRunCheckSchema),
    allowedActions: workflowRunStepActionsSchema,
  })
  .refine(({ submittedBy, submittedAt }) => (submittedBy === null) === (submittedAt === null), "Person and time of the submission go together.")
  .refine(({ finishedBy, finishedAt }) => (finishedBy === null) === (finishedAt === null), "Person and time of the end go together.")
  .refine(({ status, submittedAt }) => status !== "in_review" || submittedAt !== null, "A step in review was submitted.")
  .refine(({ status, approverRoles }) => status !== "in_review" || approverRoles.length > 0, "Only a step with approval is reviewed.")
  .refine(({ status, finishedAt }) => {
    if (status === "completed" || status === "skipped") return finishedAt !== null;
    return status === "failed" || status === "superseded" || finishedAt === null;
  }, "Only a step that ended has a person and time of its end.")
  .refine(({ status, activatedAt, dueOn }) => {
    if (status === "pending") return activatedAt === null && dueOn === null;
    return !isOneOf(WORKFLOW_RUN_CURRENT_STEP_STATUSES, status) || activatedAt !== null;
  }, "A step gets its start and due date when it becomes current.")
  .refine(({ status, skipReason }) => (status === "skipped") === (skipReason !== null), "Exactly a skipped step has a reason.")
  .refine(({ status, approverRoles, approvedBy }) => approvedBy === null || (status === "completed" && approverRoles.length > 0), "Only a completed step with approval was approved.")
  .refine(({ status, setAside }) => (status === "superseded" ? setAside : !setAside || status === "completed" || status === "skipped"), "An open step is not set aside.")
  .refine(({ status, needsReassignment }) => !needsReassignment || STEP_ACTION_STATUSES.changePerson.some((open) => open === status), "Only an open step needs another person.")
  .refine(({ status, allowedActions }) => actionsFit(allowedActions, STEP_ACTION_STATUSES, status), "The status of the step forbids an allowed action.")
  .refine(
    ({ approverRoles, allowedActions: { complete, submit } }) => !(approverRoles.length > 0 ? complete : submit).allowed,
    "A step with approval is submitted, one without is completed.",
  );
export type WorkflowRunStepDetail = z.infer<typeof workflowRunStepSchema>;

export const workflowRunDetailSchema = z
  .strictObject({
    ...runShape,
    /** The newest version when it is newer than the pinned one, for template readers; otherwise `null`. */
    newerVersion: versionSchema.nullable(),
    startedBy: taskPersonSchema,
    startedAt: utcInstantSchema,
    pausedAt: utcInstantSchema.nullable(),
    finishedAt: utcInstantSchema.nullable(),
    /** By position; a set-aside step can share one with a counted step. */
    steps: z.array(workflowRunStepSchema),
    allowedActions: workflowRunActionsSchema,
    version: versionSchema,
  })
  .refine(isClosedProjectOnly, CLOSED_PROJECT_MESSAGE)
  .refine(({ status, pausedAt }) => (status === "paused") === (pausedAt !== null), "Exactly a paused run has the time of its pause.")
  .refine(({ status, finishedAt }) => (status === "completed" || status === "canceled") === (finishedAt !== null), "Exactly a run that ended has an end.")
  .refine(({ newerVersion, workflow }) => newerVersion === null || (workflow.id !== null && newerVersion > workflow.version), "A newer version is above the pinned one, for readers of the template.")
  .refine(({ steps, stepCount }) => steps.filter(({ setAside }) => !setAside).length === stepCount, "The step count is that of the pinned version.")
  .refine(
    // An earlier row of the same key stays behind as `superseded`.
    ({ steps }) => hasDistinctItems(steps.filter(({ status }) => status !== "superseded").map(({ stepKey }) => stepKey)),
    "Only a superseded step shares its key with another one.",
  )
  .refine(({ status, steps }) => {
    const current = steps.filter((step) => isOneOf(WORKFLOW_RUN_CURRENT_STEP_STATUSES, step.status));
    return current.length <= 1 && currentStepFits(status, current[0]?.status);
  }, CURRENT_STEP_MESSAGE)
  .refine(({ status, steps }) => status !== "completed" || steps.every((step) => step.status !== "pending"), "A completed run has no step left.")
  .refine(({ status, allowedActions }) => actionsFit(allowedActions, RUN_ACTION_STATUSES, status), "The status of the run forbids an allowed action.")
  .refine(({ newerVersion, allowedActions }) => !allowedActions.migrate.allowed || newerVersion !== null, "A run moves only to a newer version.")
  .refine(({ status, steps }) => {
    if (status === "active") return true;
    const possible = STEP_ACTIONS_OF_HALTED_RUN[status];
    return steps.every((step) => allowedNames(step.allowedActions).every((name) => possible.includes(name)));
  }, "The status of the run forbids an allowed step action.")
  .refine(
    ({ projectClosed, allowedActions, steps }) =>
      !projectClosed || [allowedActions, ...steps.map((step) => step.allowedActions)].every((actions) => allowedNames(actions).length === 0),
    "A closed project allows no action.",
  );
export type WorkflowRunDetail = z.infer<typeof workflowRunDetailSchema>;

/** `GET /api/v1/workflow-runs/:runId`. */
export const workflowRunDetailResponseSchema = z.strictObject({ ok: z.literal(true), run: workflowRunDetailSchema });
export type WorkflowRunDetailResponse = z.infer<typeof workflowRunDetailResponseSchema>;

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export const workflowRunEventSchema = z
  .strictObject({
    id: z.string().min(1),
    kind: z.enum(WORKFLOW_RUN_EVENT_KINDS),
    actor: taskPersonSchema,
    /** The step a `step_*` event is about. */
    step: z.strictObject({ id: z.string().min(1), title: z.string().min(1) }).nullable(),
    reason: z.string().min(1).nullable(),
    /** Both versions of `run_migrated`. */
    fromVersion: versionSchema.nullable(),
    toVersion: versionSchema.nullable(),
    createdAt: utcInstantSchema,
  })
  .refine(({ kind, step }) => kind.startsWith("step_") === (step !== null), "Exactly a step event names a step.")
  .refine(({ kind, reason }) => isOneOf(WORKFLOW_RUN_REASON_EVENT_KINDS, kind) === (reason !== null), "The reason does not fit the event.")
  .refine(({ kind, fromVersion, toVersion }) =>
    kind === "run_migrated"
      ? fromVersion !== null && toVersion !== null && toVersion > fromVersion
      : fromVersion === null && toVersion === null, "Exactly a move names two versions.");
export type WorkflowRunEvent = z.infer<typeof workflowRunEventSchema>;

/** `GET /api/v1/workflow-runs/:runId/events` (`limit` and `cursor` are read by the shared page request): newest first. */
export const workflowRunEventListResponseSchema = pageSchema(workflowRunEventSchema);
export type WorkflowRunEventListResponse = z.infer<typeof workflowRunEventListResponseSchema>;

// ---------------------------------------------------------------------------
// Commands (`Idempotency-Key` header)
// ---------------------------------------------------------------------------

/**
 * `POST /api/v1/workflow-runs`. `workflowVersion` is the version on screen; one
 * that is no longer the newest is `409`. Without `ownerUserId` the caller owns
 * the run, and a step without a person in `people` goes to the run owner.
 */
export const workflowRunCreateRequestSchema = z.strictObject({
  workflowId: resourceScopeIdSchema,
  workflowVersion: templateVersionSchema,
  scope: resourceScopeSchema,
  name: runNameSchema,
  ownerUserId: resourceScopeIdSchema.optional(),
  people: z
    .array(z.strictObject({ stepKey: workflowKeySchema, userId: resourceScopeIdSchema }))
    .max(WORKFLOW_STEPS_MAX, `Choose people for at most ${WORKFLOW_STEPS_MAX} steps.`)
    .refine((people) => hasDistinctItems(people.map(({ stepKey }) => stepKey)), "Choose one person for each step.")
    .optional(),
});
export type WorkflowRunCreateRequest = z.output<typeof workflowRunCreateRequestSchema>;

/** `PATCH /api/v1/workflow-runs/:runId`: at least one field; the owner only by a scope leader. */
export const workflowRunUpdateRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    name: runNameSchema.optional(),
    ownerUserId: resourceScopeIdSchema.optional(),
  })
  .refine(({ name, ownerUserId }) => name !== undefined || ownerUserId !== undefined, "Change at least one field.");
export type WorkflowRunUpdateRequest = z.output<typeof workflowRunUpdateRequestSchema>;

const withReason = { reason: reasonSchema, expectedVersion: expectedVersionSchema };
const withoutReason = { expectedVersion: expectedVersionSchema };

/** `POST /api/v1/workflow-runs/:runId/transitions`. Only an action that needs a reason takes one. */
export const workflowRunTransitionRequestSchema = z.discriminatedUnion(
  "action",
  [
    z.strictObject({ action: z.literal("pause"), ...withReason }),
    z.strictObject({ action: z.literal("resume"), ...withoutReason }),
    z.strictObject({ action: z.literal("cancel"), ...withReason }),
    /** To the newest version; an older target is `409`, the pinned one changes nothing. */
    z.strictObject({ action: z.literal("migrate"), targetVersion: templateVersionSchema, ...withReason }),
  ],
  "Choose pause, resume, cancel or migrate.",
);
export type WorkflowRunTransitionRequest = z.output<typeof workflowRunTransitionRequestSchema>;

/** `POST /api/v1/workflow-runs/:runId/steps/:stepId/transitions`. Only an action that needs a reason takes one. */
export const workflowRunStepTransitionRequestSchema = z.discriminatedUnion(
  "action",
  [
    z.strictObject({ action: z.literal("complete"), ...withoutReason }),
    z.strictObject({ action: z.literal("submit"), ...withoutReason }),
    z.strictObject({ action: z.literal("approve"), ...withoutReason }),
    z.strictObject({ action: z.literal("return"), ...withReason }),
    z.strictObject({ action: z.literal("fail"), ...withReason }),
    z.strictObject({ action: z.literal("retry"), ...withoutReason }),
    z.strictObject({ action: z.literal("skip"), ...withReason }),
  ],
  "Choose complete, submit, approve, return, fail, retry or skip.",
);
export type WorkflowRunStepTransitionRequest = z.output<typeof workflowRunStepTransitionRequestSchema>;

/** `PUT /api/v1/workflow-runs/:runId/steps/:stepId/assignee`: an active reader of the scope. */
export const workflowRunAssigneeRequestSchema = z.strictObject({
  userId: resourceScopeIdSchema,
  expectedVersion: expectedVersionSchema,
});
export type WorkflowRunAssigneeRequest = z.output<typeof workflowRunAssigneeRequestSchema>;

/** `PUT /api/v1/workflow-runs/:runId/steps/:stepId/checks`: all ticks of the current attempt; an empty list clears them. */
export const workflowRunChecksRequestSchema = z.strictObject({
  checkedItemKeys: z
    .array(workflowKeySchema)
    .max(WORKFLOW_CHECKLIST_ITEMS_MAX, `Tick at most ${WORKFLOW_CHECKLIST_ITEMS_MAX} items.`)
    .refine(hasDistinctItems, "Tick each item only once."),
  expectedVersion: expectedVersionSchema,
});
export type WorkflowRunChecksRequest = z.output<typeof workflowRunChecksRequestSchema>;

const evidenceRequestShape = {
  label: resourceScopeLine(WORKFLOW_RUN_EVIDENCE_LABEL_MAX_LENGTH).optional(),
  expectedVersion: expectedVersionSchema,
};
/** `POST /api/v1/workflow-runs/:runId/steps/:stepId/evidence`: a link, or a revision of a live file the caller uploaded. */
export const workflowRunEvidenceRequestSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("file_revision"), fileRevisionId: resourceScopeIdSchema, ...evidenceRequestShape }),
    z.strictObject({ kind: z.literal("external_url"), url: evidenceUrlSchema, ...evidenceRequestShape }),
  ],
  "Choose external_url or file_revision.",
);
export type WorkflowRunEvidenceRequest = z.output<typeof workflowRunEvidenceRequestSchema>;

/** `POST /api/v1/workflow-runs/:runId/evidence/:evidenceId/withdraw`: proof of the current attempt. */
export const workflowRunWithdrawRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type WorkflowRunWithdrawRequest = z.output<typeof workflowRunWithdrawRequestSchema>;

/** Every command: the run now, the version the command committed and its mutation id, `null` when nothing had to change. */
export const workflowRunCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  run: workflowRunDetailSchema,
  version: versionSchema,
  mutationId: z.string().min(1).nullable(),
});
export type WorkflowRunCommandResponse = z.infer<typeof workflowRunCommandResponseSchema>;
