// Shared request contract (`shared.request-contracts`, TASK-196; AC-06,
// AC-INT-04, DEC-020, DEC-023, DEC-025, DEC-040): the limits, statuses, refusal
// reasons, requests and responses of `/api/v1/requests` and
// `/api/v1/scope-changes`. A request ends in one task, in a scope change that
// alters the plan only after approval, or as rejected. An answer has three
// shapes: `access: "leader"`; `access: "staff"`, without the client and with
// no amount; and `projectHidden: true` for the person who captured a request
// whose project they cannot see, without project, task, client, scope change
// and plan impact. Web session only.
import { z } from "zod";
import type { IntakeRefusalReason, IntakeState, ScopeChangeStatus as DomainScopeChangeStatus } from "../triage/index";
import { clientRecordRefSchema } from "./clients";
import { pageSchema } from "./common";
import { baselineMilestoneInputSchema, createBaselineRequestSchema, expectedVersionSchema, weightedProgressSchema } from "./milestones";
import { calendarDateSchema } from "./projects";
import {
  RESOURCE_SCOPE_NAME_MAX_LENGTH,
  resourceScopeIdSchema,
  resourceScopeLine,
  resourceScopeName,
  resourceScopeNote,
  resourceScopeSearchTextSchema,
  resourceScopeText,
} from "./resource-scope";
import { createTaskRequestSchema, TASK_PROJECT_CLOSED_REASON, taskPersonSchema } from "./tasks";

// ---------------------------------------------------------------------------
// Limits, enums and reasons
// ---------------------------------------------------------------------------

export const INTAKE_ITEM_KINDS = ["request", "idea"] as const;
export const INTAKE_ITEM_STATUSES = [
  "captured",
  "triage",
  "in_scope",
  "out_of_scope",
  "rejected",
] as const satisfies readonly IntakeState[];
export type IntakeItemStatus = (typeof INTAKE_ITEM_STATUSES)[number];
/** `leader`: an `owner`, Director or CTO who reads the request; `staff`: any other reader of its project, or of a request without one. */
export const INTAKE_ITEM_ACCESS = ["leader", "staff"] as const;

export const INTAKE_ITEM_TITLE_MAX_LENGTH = RESOURCE_SCOPE_NAME_MAX_LENGTH;
export const INTAKE_ITEM_DESCRIPTION_MAX_LENGTH = 4000;
export const INTAKE_ITEM_SOURCE_REF_MAX_LENGTH = 500;
export const INTAKE_ITEM_REASON_MAX_LENGTH = 500;

export const SCOPE_CHANGE_STATUSES = ["proposed", "approved", "rejected"] as const satisfies readonly DomainScopeChangeStatus[];
/** The guard's `MAX_AUDIT_REASON_LENGTH`: an approval copies the reason to the plan version. */
export const SCOPE_CHANGE_REASON_MAX_LENGTH = 500;
/** Days earlier or later. */
export const SCOPE_CHANGE_SCHEDULE_DAYS_MAX = 3650;
/** Fewer than a plan revision adds, so that plan, scope change and request fit one write (`B06-L1-11`). */
export const SCOPE_CHANGE_ADDED_MILESTONES_MAX = 20;

/** `TRANSITION_REJECTED` refinements of a request write (`reason` in the envelope). */
export const INTAKE_ITEM_REJECTION_REASONS = {
  /** The project is `completed`, `canceled` or archived. */
  projectClosed: TASK_PROJECT_CLOSED_REASON,
  /** The status takes no edit from this person: `captured`, for the leader also `triage`. */
  notEditable: "REQUEST_NOT_EDITABLE",
  transitionNotAllowed: "REQUEST_TRANSITION_NOT_ALLOWED",
  /** Accepting and proposing start from `triage`. */
  notInTriage: "REQUEST_NOT_IN_TRIAGE",
  /** Accepting and proposing need a project. */
  projectRequired: "REQUEST_PROJECT_REQUIRED",
  /** A scope change was proposed, rejected or not, so the project stays. */
  projectFixed: "REQUEST_PROJECT_FIXED",
} as const;
export type IntakeItemRejectionReason = (typeof INTAKE_ITEM_REJECTION_REASONS)[keyof typeof INTAKE_ITEM_REJECTION_REASONS];

/** `TRANSITION_REJECTED` refinements of proposing and deciding a scope change. */
export const SCOPE_CHANGE_REJECTION_REASONS = {
  /** A finite project has no plan yet. */
  baselineMissing: "SCOPE_CHANGE_BASELINE_MISSING",
  /** The plan changed after the proposal; it can only be rejected. */
  stale: "SCOPE_CHANGE_STALE",
  /** It was decided already. */
  notOpen: "SCOPE_CHANGE_NOT_OPEN",
} as const satisfies Record<string, IntakeRefusalReason>;
export type ScopeChangeRejectionReason = (typeof SCOPE_CHANGE_REJECTION_REASONS)[keyof typeof SCOPE_CHANGE_REJECTION_REASONS];

// ---------------------------------------------------------------------------
// Shared parts
// ---------------------------------------------------------------------------

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
const versionSchema = z.number().int().min(1);
const kindSchema = z.enum(INTAKE_ITEM_KINDS, "Choose request or idea.");
const namedRefSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1) });

/** What every reader of a request sees, the person who captured it included. */
const requestShape = {
  id: z.string().min(1),
  kind: z.enum(INTAKE_ITEM_KINDS),
  title: z.string().min(1),
  status: z.enum(INTAKE_ITEM_STATUSES),
  capturedBy: taskPersonSchema,
  updatedAt: utcInstantSchema,
};

/** `in_scope` and `out_of_scope` need a project; the other statuses can have one. */
const hasNeededProject = ({ status, project }: { status: IntakeItemStatus; project: object | null }) =>
  project !== null || (status !== "in_scope" && status !== "out_of_scope");
const PROJECT_MISSING_MESSAGE = "A request in or out of scope has a project.";

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

/**
 * `open`: `captured`, `triage`, or `out_of_scope` with a `proposed` change,
 * without a project or in an open one; `decided`: `in_scope`, `rejected`, or
 * `out_of_scope` with an `approved` change. An undecided request of a closed
 * project is in `all` only.
 */
export const INTAKE_ITEM_LIST_STATES = ["open", "decided", "all"] as const;

/**
 * `GET /api/v1/requests` query (`limit` and `cursor` are read by the shared
 * page request). `projectId` and `clientId` never match a row whose project is
 * hidden from the reader; `clientId` is `403` for `Staff`.
 */
export const intakeItemListQuerySchema = z.strictObject({
  state: z.enum(INTAKE_ITEM_LIST_STATES, "Choose open, decided or all.").default("open"),
  kind: kindSchema.optional(),
  projectId: resourceScopeIdSchema.optional(),
  clientId: resourceScopeIdSchema.optional(),
  /** Captured by the caller. */
  mine: z
    .literal("true", "Use true.")
    .transform(() => true as const)
    .optional(),
  /** Matches the title only. */
  q: resourceScopeSearchTextSchema.optional(),
});
export type IntakeItemListQueryInput = z.input<typeof intakeItemListQuerySchema>;
export type IntakeItemListQuery = z.output<typeof intakeItemListQuerySchema>;

/** One row. It names no client and no amount for anybody; the detail does. */
export const intakeItemListItemSchema = z.discriminatedUnion("projectHidden", [
  z
    .strictObject({
      ...requestShape,
      projectHidden: z.literal(false),
      project: namedRefSchema.nullable(),
      /** The open or approved scope change of a request that is out of scope. */
      scopeChangeStatus: z.enum(["proposed", "approved"]).nullable(),
    })
    .refine(hasNeededProject, PROJECT_MISSING_MESSAGE)
    .refine(({ status, scopeChangeStatus }) => (status === "out_of_scope") === (scopeChangeStatus !== null), "Exactly a request out of scope has a scope change."),
  z.strictObject({ ...requestShape, projectHidden: z.literal(true) }),
]);
export type IntakeItemListItem = z.infer<typeof intakeItemListItemSchema>;

/** `GET /api/v1/requests`: newest change first, then id. */
export const intakeItemListResponseSchema = pageSchema(intakeItemListItemSchema);
export type IntakeItemListResponse = z.infer<typeof intakeItemListResponseSchema>;

// ---------------------------------------------------------------------------
// Scope change
// ---------------------------------------------------------------------------

/** A milestone the change adds, with every value a new proposal starts from. */
const addedMilestoneSchema = z.strictObject({
  name: z.string().min(1),
  criteria: z.string(),
  weight: z.number().int().min(1),
  startDate: calendarDateSchema.nullable(),
  targetDate: calendarDateSchema,
});

const scopeChangeShape = {
  id: z.string().min(1),
  status: z.enum(SCOPE_CHANGE_STATUSES),
  scheduleImpactDays: z.number().int().min(-SCOPE_CHANGE_SCHEDULE_DAYS_MAX).max(SCOPE_CHANGE_SCHEDULE_DAYS_MAX),
  reason: z.string().min(1),
  addMilestones: z.array(addedMilestoneSchema).max(SCOPE_CHANGE_ADDED_MILESTONES_MAX),
  /** With the present name, also when the milestone left the plan since. */
  excludeMilestones: z.array(namedRefSchema),
  /** The plan version it was proposed on; `null` for a retainer, which has no plan. */
  baseBaselineVersion: versionSchema.nullable(),
  approvedBaselineVersion: versionSchema.nullable(),
  /** Still `proposed`, but the plan changed since: it can only be rejected. */
  stale: z.boolean(),
  proposedBy: taskPersonSchema,
  proposedAt: utcInstantSchema,
  decidedBy: taskPersonSchema.nullable(),
  decidedAt: utcInstantSchema.nullable(),
  decidedReason: z.string().min(1).nullable(),
  /** What a decision sends as `expectedVersion`. */
  version: versionSchema,
};
interface ScopeChangeState {
  status: DomainScopeChangeStatus;
  addMilestones: unknown[];
  excludeMilestones: unknown[];
  baseBaselineVersion: number | null;
  approvedBaselineVersion: number | null;
  stale: boolean;
  decidedBy: object | null;
  decidedAt: string | null;
  decidedReason: string | null;
}
/** The state part of a scope change, the same for every reader. */
function scopeChangeRule(change: ScopeChangeState, ctx: z.RefinementCtx): void {
  const refuse = (message: string) => ctx.addIssue({ code: "custom", message });
  const { status, baseBaselineVersion } = change;
  const isDecided = status !== "proposed";
  if ((change.decidedBy !== null) !== isDecided || (change.decidedAt !== null) !== isDecided) {
    refuse("Exactly a decided scope change has a person and time of the decision.");
  }
  if ((change.decidedReason !== null) !== (status === "rejected")) refuse("Exactly a rejected scope change has a reason of the decision.");
  if (change.stale && isDecided) refuse("Only an open scope change is stale.");
  const approvedVersion = status === "approved" && baseBaselineVersion !== null ? baseBaselineVersion + 1 : null;
  if (change.approvedBaselineVersion !== approvedVersion) refuse("An approval makes the next plan version.");
  if (baseBaselineVersion === null && change.addMilestones.length + change.excludeMilestones.length > 0) {
    refuse("A scope change without a plan has no milestones.");
  }
}

/** A scope change as a leader sees it; a lower cost is negative. */
export const scopeChangeWithCostSchema = z
  .strictObject({ ...scopeChangeShape, costVisible: z.literal(true), costImpactIdr: z.number().int() })
  .superRefine(scopeChangeRule);
export type ScopeChangeWithCost = z.infer<typeof scopeChangeWithCostSchema>;
/** The same for everybody else who reads the project: that there is a cost, never the amount. */
export const scopeChangeWithoutCostSchema = z
  .strictObject({ ...scopeChangeShape, costVisible: z.literal(false), costImpactIdr: z.null() })
  .superRefine(scopeChangeRule);
export type ScopeChangeWithoutCost = z.infer<typeof scopeChangeWithoutCostSchema>;

const planStateSchema = z.strictObject({
  progress: weightedProgressSchema,
  /** The latest target date of the plan; `null` when no milestone is left. */
  lastTargetDate: calendarDateSchema.nullable(),
});
/** The plan now and after an approval; nothing has changed yet. */
export const scopeChangePlanImpactSchema = z.strictObject({ before: planStateSchema, after: planStateSchema });
export type ScopeChangePlanImpact = z.infer<typeof scopeChangePlanImpactSchema>;

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

const detailShape = {
  ...requestShape,
  description: z.string(),
  /** Where it came from; `null` when nobody said. */
  sourceRef: z.string().min(1).nullable(),
  createdAt: utcInstantSchema,
  decidedBy: taskPersonSchema.nullable(),
  decidedAt: utcInstantSchema.nullable(),
  /** What the person who asked reads after a rejection. */
  decisionReason: z.string().min(1).nullable(),
};
interface DecisionState {
  status: IntakeItemStatus;
  decidedBy: object | null;
  decidedAt: string | null;
  decisionReason: string | null;
}
function decisionRule(request: DecisionState, ctx: z.RefinementCtx): void {
  const refuse = (message: string) => ctx.addIssue({ code: "custom", message });
  const { status, decidedBy, decidedAt, decisionReason } = request;
  if ((decidedBy === null) !== (decidedAt === null)) refuse("Person and time of the decision go together.");
  // Out of scope it is the scope change that is decided, so both are possible there.
  if ((status === "captured" || status === "triage") && decidedAt !== null) refuse("An open request has no decision.");
  if ((status === "in_scope" || status === "rejected") && decidedAt === null) refuse("A decided request has a person and time of the decision.");
  if ((decisionReason !== null) !== (status === "rejected")) refuse("Exactly a rejected request has a reason.");
}

const visibleShape = {
  ...detailShape,
  projectHidden: z.literal(false),
  project: z
    .strictObject({
      ...namedRefSchema.shape,
      /** Everything stays readable and nothing can be written. */
      closed: z.boolean(),
      /** Only the `owner` decides a scope change here. */
      requiresOwnerApproval: z.boolean(),
    })
    .nullable(),
  /** The one task the request became. */
  task: z.strictObject({ id: z.string().min(1), title: z.string().min(1) }).nullable(),
  /** Only for an open scope change on the current plan; `null` for a stale one and for a retainer. */
  planImpact: scopeChangePlanImpactSchema.nullable(),
  version: versionSchema,
};

/**
 * What the reader may do now; the server decides again on every write.
 * `accept` and `proposeScopeChange` stay `true` without a project: the screen
 * asks for one first (`REQUEST_PROJECT_REQUIRED`).
 */
export const intakeItemAllowedActionsSchema = z.strictObject({
  /** Kind, title, description and source. */
  edit: z.boolean(),
  changeProject: z.boolean(),
  /** Always `false` while `clients` is off. */
  changeClient: z.boolean(),
  startTriage: z.boolean(),
  reject: z.boolean(),
  accept: z.boolean(),
  proposeScopeChange: z.boolean(),
  approveScopeChange: z.boolean(),
  /** Also possible for a stale scope change. */
  rejectScopeChange: z.boolean(),
});
export type IntakeItemAllowedActions = z.infer<typeof intakeItemAllowedActionsSchema>;

const NO = z.literal(false);
/** `Staff` edit the text of their own request and decide nothing. */
const staffAllowedActionsSchema = z.strictObject({
  edit: z.boolean(),
  changeProject: NO,
  changeClient: NO,
  startTriage: NO,
  reject: NO,
  accept: NO,
  proposeScopeChange: NO,
  approveScopeChange: NO,
  rejectScopeChange: NO,
});
const hiddenAllowedActionsSchema = z.strictObject({ ...staffAllowedActionsSchema.shape, edit: NO });

/** Statuses in which each action on the request can be allowed (Register C). */
const ACTION_STATUSES = {
  edit: ["captured", "triage"],
  changeProject: ["captured", "triage"],
  changeClient: ["captured", "triage"],
  startTriage: ["captured"],
  reject: ["captured", "triage"],
  accept: ["triage"],
  proposeScopeChange: ["triage"],
  approveScopeChange: ["out_of_scope"],
  rejectScopeChange: ["out_of_scope"],
} as const satisfies Record<keyof IntakeItemAllowedActions, readonly IntakeItemStatus[]>;

interface VisibleState extends DecisionState {
  project: { closed: boolean } | null;
  task: object | null;
  scopeChanges: Pick<ScopeChangeState, "status" | "stale" | "baseBaselineVersion">[];
  planImpact: object | null;
  allowedActions: IntakeItemAllowedActions;
}
/** The state part of a request whose project the reader sees, the same for leaders and `Staff`. */
function visibleRequestRule(request: VisibleState, ctx: z.RefinementCtx): void {
  const refuse = (message: string) => ctx.addIssue({ code: "custom", message });
  const { status, project, scopeChanges, allowedActions } = request;
  decisionRule(request, ctx);
  if (!hasNeededProject(request)) refuse(PROJECT_MISSING_MESSAGE);
  if ((request.task !== null) !== (status === "in_scope")) refuse("Exactly a request in scope has its task.");

  // Newest first, and a new one is proposed only after the last one was rejected.
  const [newest, ...older] = scopeChanges;
  const isRunning = newest !== undefined && newest.status !== "rejected";
  if (isRunning !== (status === "out_of_scope") || older.some((change) => change.status !== "rejected")) {
    refuse("Exactly a request out of scope has one scope change that is not rejected.");
  }
  if (scopeChanges.length > 0 && project === null) refuse("A request with a scope change keeps its project.");
  const open = newest?.status === "proposed" ? newest : undefined;
  if (request.planImpact !== null && (open === undefined || open.stale || open.baseBaselineVersion === null)) {
    refuse("Only an open scope change on the current plan has an impact.");
  }

  const allowed = (Object.keys(ACTION_STATUSES) as (keyof IntakeItemAllowedActions)[]).filter((action) => allowedActions[action]);
  if (allowed.some((action) => !(ACTION_STATUSES[action] as readonly string[]).includes(status))) {
    refuse("The status of the request forbids an allowed action.");
  }
  if (project?.closed === true && allowed.length > 0) refuse("A closed project allows no action.");
  if (allowedActions.changeProject && scopeChanges.length > 0) refuse("A request with a scope change keeps its project.");
  if (allowedActions.approveScopeChange && (open === undefined || open.stale)) refuse("Only an open scope change on the current plan is approved.");
  if (allowedActions.rejectScopeChange && open === undefined) refuse("Only an open scope change is rejected.");
}

const leaderDetailSchema = z
  .strictObject({
    ...visibleShape,
    access: z.literal("leader"),
    /** `null` without a client; absent while `clients` is off. */
    client: clientRecordRefSchema.nullable().optional(),
    /** Newest first. */
    scopeChanges: z.array(scopeChangeWithCostSchema),
    allowedActions: intakeItemAllowedActionsSchema,
  })
  .superRefine(visibleRequestRule)
  .refine(({ client, allowedActions }) => !allowedActions.changeClient || client !== undefined, "Without the module there is no client to change.");

const staffDetailSchema = z
  .strictObject({
    ...visibleShape,
    access: z.literal("staff"),
    scopeChanges: z.array(scopeChangeWithoutCostSchema),
    allowedActions: staffAllowedActionsSchema,
  })
  .superRefine(visibleRequestRule)
  .refine(({ status, allowedActions }) => !allowedActions.edit || status === "captured", "The person who captured a request edits it until triage.");

/**
 * The person who captured a request reads its text and the answer after it
 * moved to a project they cannot see. Nothing says what happens there, so a
 * request out of scope has no person or time of a decision.
 */
const hiddenDetailSchema = z
  .strictObject({ ...detailShape, projectHidden: z.literal(true), allowedActions: hiddenAllowedActionsSchema })
  .superRefine(decisionRule)
  .refine(({ status, decidedAt }) => status !== "out_of_scope" || decidedAt === null, "A decision on the scope change is not named.");

const visibleDetailSchema = z.discriminatedUnion("access", [leaderDetailSchema, staffDetailSchema]);
export const intakeItemDetailSchema = z.discriminatedUnion("projectHidden", [visibleDetailSchema, hiddenDetailSchema]);
export type IntakeItemDetail = z.infer<typeof intakeItemDetailSchema>;

/** `GET /api/v1/requests/:requestId`. */
export const intakeItemDetailResponseSchema = z.strictObject({ ok: z.literal(true), request: intakeItemDetailSchema });
export type IntakeItemDetailResponse = z.infer<typeof intakeItemDetailResponseSchema>;

// ---------------------------------------------------------------------------
// Commands (`Idempotency-Key` header)
// ---------------------------------------------------------------------------

const titleSchema = resourceScopeName("Enter a title.");
const descriptionSchema = resourceScopeText(INTAKE_ITEM_DESCRIPTION_MAX_LENGTH);
const sourceRefSchema = resourceScopeLine(INTAKE_ITEM_SOURCE_REF_MAX_LENGTH).min(1, "Say where it came from, or leave it out.");
const reasonSchema = resourceScopeNote(INTAKE_ITEM_REASON_MAX_LENGTH, "Enter a reason.");

/** `POST /api/v1/requests`: a title is enough. Only a leader names a client; from `Staff` it is `403`. */
export const intakeItemCreateRequestSchema = z.strictObject({
  kind: kindSchema,
  title: titleSchema,
  description: descriptionSchema.optional(),
  sourceRef: sourceRefSchema.optional(),
  projectId: resourceScopeIdSchema.optional(),
  clientId: resourceScopeIdSchema.optional(),
});
export type IntakeItemCreateRequest = z.output<typeof intakeItemCreateRequestSchema>;

/** Fields `PATCH /api/v1/requests/:requestId` can change; the last two only by the leader of the request. */
export const INTAKE_ITEM_EDITABLE_FIELDS = ["kind", "title", "description", "sourceRef", "projectId", "clientId"] as const;

/**
 * `PATCH /api/v1/requests/:requestId`: at least one field; `null` clears the
 * source, project or client. `projectId` and `clientId` are sent only when
 * they change: naming one is `403` for everybody but the leader.
 */
export const intakeItemUpdateRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    kind: kindSchema.optional(),
    title: titleSchema.optional(),
    description: descriptionSchema.optional(),
    sourceRef: sourceRefSchema.nullable().optional(),
    projectId: resourceScopeIdSchema.nullable().optional(),
    clientId: resourceScopeIdSchema.nullable().optional(),
  })
  .refine((value) => INTAKE_ITEM_EDITABLE_FIELDS.some((field) => value[field] !== undefined), "Change at least one field.");
export type IntakeItemUpdateRequest = z.output<typeof intakeItemUpdateRequestSchema>;

/** `POST /api/v1/requests/:requestId/transitions`. Exactly a rejection takes a reason. */
export const intakeItemTransitionRequestSchema = z.discriminatedUnion(
  "action",
  [
    z.strictObject({ action: z.literal("start_triage"), expectedVersion: expectedVersionSchema }),
    z.strictObject({ action: z.literal("reject"), reason: reasonSchema, expectedVersion: expectedVersionSchema }),
  ],
  "Choose start_triage or reject.",
);
export type IntakeItemTransitionRequest = z.output<typeof intakeItemTransitionRequestSchema>;

/** `POST /api/v1/requests/:requestId/accept`: a new task with a person, or an assigned task of the same project. */
export const intakeItemAcceptRequestSchema = z.discriminatedUnion(
  "mode",
  [
    z.strictObject({
      mode: z.literal("create"),
      task: createTaskRequestSchema.refine((task) => typeof task.assigneeUserId === "string", {
        path: ["assigneeUserId"],
        message: "Choose who does the task.",
      }),
      expectedVersion: expectedVersionSchema,
    }),
    z.strictObject({ mode: z.literal("link"), taskId: resourceScopeIdSchema, expectedVersion: expectedVersionSchema }),
  ],
  "Choose create or link.",
);
export type IntakeItemAcceptRequestInput = z.input<typeof intakeItemAcceptRequestSchema>;
export type IntakeItemAcceptRequest = z.output<typeof intakeItemAcceptRequestSchema>;

const WHOLE_RUPIAH_MESSAGE = "Enter the cost change in whole rupiah.";
const WHOLE_DAYS_MESSAGE = "Enter whole days.";
const SCHEDULE_DAYS_MESSAGE = `Use at most ${SCOPE_CHANGE_SCHEDULE_DAYS_MAX} days.`;

/**
 * `POST /api/v1/requests/:requestId/scope-changes`, with the version of the
 * request. `0` days and `0` rupiah are said on purpose, so nothing has a
 * default. A lower cost is negative; the screen reads the digits with
 * `parseRupiah()` and takes the sign from a choice.
 */
export const scopeChangeCreateRequestSchema = z.strictObject({
  scheduleImpactDays: z
    .number(WHOLE_DAYS_MESSAGE)
    .int(WHOLE_DAYS_MESSAGE)
    .min(-SCOPE_CHANGE_SCHEDULE_DAYS_MAX, SCHEDULE_DAYS_MESSAGE)
    .max(SCOPE_CHANGE_SCHEDULE_DAYS_MAX, SCHEDULE_DAYS_MESSAGE),
  costImpactIdr: z.number(WHOLE_RUPIAH_MESSAGE).int(WHOLE_RUPIAH_MESSAGE),
  reason: resourceScopeNote(SCOPE_CHANGE_REASON_MAX_LENGTH, "Enter a reason."),
  addMilestones: z
    .array(baselineMilestoneInputSchema)
    .max(SCOPE_CHANGE_ADDED_MILESTONES_MAX, `Add at most ${SCOPE_CHANGE_ADDED_MILESTONES_MAX} milestones.`),
  /** The list of a plan revision, without its default. */
  excludeMilestoneIds: createBaselineRequestSchema.shape.excludeMilestoneIds.unwrap(),
  expectedVersion: expectedVersionSchema,
});
export type ScopeChangeCreateRequestInput = z.input<typeof scopeChangeCreateRequestSchema>;
export type ScopeChangeCreateRequest = z.output<typeof scopeChangeCreateRequestSchema>;

/** `POST /api/v1/scope-changes/:scopeChangeId/decision`, with the version of the scope change. Exactly a rejection takes a reason. */
export const scopeChangeDecisionRequestSchema = z.discriminatedUnion(
  "decision",
  [
    z.strictObject({ decision: z.literal("approve"), expectedVersion: expectedVersionSchema }),
    z.strictObject({ decision: z.literal("reject"), reason: reasonSchema, expectedVersion: expectedVersionSchema }),
  ],
  "Choose approve or reject.",
);
export type ScopeChangeDecisionRequest = z.output<typeof scopeChangeDecisionRequestSchema>;

/**
 * Every command, also those of a scope change: the request now, the version
 * the command committed on the record whose `expectedVersion` was sent (1 for
 * a new request), and its mutation id, `null` when nothing had to change. A
 * replay by the person who captured it, after its project was hidden from
 * them, gets the second shape, without a version.
 */
export const intakeItemCommandResponseSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    request: visibleDetailSchema,
    version: versionSchema,
    mutationId: z.string().min(1).nullable(),
  }),
  z.strictObject({ ok: z.literal(true), request: hiddenDetailSchema, mutationId: z.string().min(1).nullable() }),
]);
export type IntakeItemCommandResponse = z.infer<typeof intakeItemCommandResponseSchema>;
