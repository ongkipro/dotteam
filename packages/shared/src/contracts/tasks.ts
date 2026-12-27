// Shared task contract (`api.tasks`, TASK-060): the create, edit and
// assignment requests, the list/detail/activity/people response shapes with
// their field allowlists, the list filter query and its query string. Used by
// the Worker routes and the web client (docs/spec/07 §Shared service and data
// contract, AC-14, AC-INT-03, AC-INT-12, `B02-L2-01`–`05`).
import { z } from "zod";
import { isReadyEvidence, type TaskStatus } from "../task-status/index";
import { pageSchema } from "./common";
import { evidenceProvenanceSchema, githubUrlSchema } from "./github-evidence";
import { MILESTONE_STATUSES } from "./milestones";
import { calendarDateSchema, PROJECT_ID_MAX_LENGTH } from "./projects";

export const TASK_STATUSES = [
  "backlog",
  "ready",
  "in_progress",
  "in_review",
  "done",
  "canceled",
] as const satisfies readonly TaskStatus[];

/** P0 Urgent, P1 High, P2 Normal (default), P3 Low; fixed until Batch 06 (`B02-L2-18`). */
export const TASK_PRIORITIES = [0, 1, 2, 3] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const TASK_DEFAULT_PRIORITY = 2 satisfies TaskPriority;

export const TASK_TITLE_MAX_LENGTH = 200;
export const TASK_DESCRIPTION_MAX_LENGTH = 10_000;
/** Upper bound for task and user ids in paths and bodies (the guard's identifier limit). */
export const TASK_ID_MAX_LENGTH = PROJECT_ID_MAX_LENGTH;
/** Upper bound for the raw `q` search text; no stored title is longer. */
export const TASK_SEARCH_MAX_LENGTH = TASK_TITLE_MAX_LENGTH;

/** `422` reason when the task's project is `completed` or `canceled` (`B02-L2-05`). */
export const TASK_PROJECT_CLOSED_REASON = "PROJECT_CLOSED";
/** `422` reason when an unassign is asked outside `backlog` (`B02-L2-04`). */
export const TASK_UNASSIGN_OUTSIDE_BACKLOG_REASON = "UNASSIGN_OUTSIDE_BACKLOG";

/**
 * Create fields only a Director, CTO or `owner` may send (`B02-L2-01`,
 * `B02-L2-02`); a `Staff` request naming any of them is `403`, so `Staff`
 * creates an unassigned P2 `backlog` task with title and description only.
 */
export const LEADER_ONLY_CREATE_FIELDS = [
  "priority",
  "startDate",
  "dueDate",
  "assigneeUserId",
  "reviewerUserId",
] as const;

/** Fields `PATCH /api/v1/tasks/:taskId` can change; who may change which is `B02-L2-02`. */
export const TASK_EDITABLE_FIELDS = [
  "title",
  "description",
  "priority",
  "startDate",
  "dueDate",
  "reviewerUserId",
] as const;
export type TaskEditableField = (typeof TASK_EDITABLE_FIELDS)[number];

export const taskStatusSchema = z.enum(TASK_STATUSES);
export const taskPrioritySchema = z.literal(TASK_PRIORITIES, "Choose a priority from P0 to P3.");

const identifierSchema = z
  .string()
  .min(1, "Choose a value.")
  .max(TASK_ID_MAX_LENGTH, `Use at most ${TASK_ID_MAX_LENGTH} characters.`);

const titleSchema = z
  .string()
  .trim()
  .min(1, "Enter a task title.")
  .max(TASK_TITLE_MAX_LENGTH, `Use at most ${TASK_TITLE_MAX_LENGTH} characters.`);

const descriptionSchema = z
  .string()
  .max(TASK_DESCRIPTION_MAX_LENGTH, `Use at most ${TASK_DESCRIPTION_MAX_LENGTH} characters.`);

/** Version the client last read; a stale value is `409 VERSION_CONFLICT`. */
const expectedVersionSchema = z
  .number("Send the version you last loaded.")
  .int("Send the version you last loaded.")
  .min(1, "Send the version you last loaded.");

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

const DATE_ORDER_MESSAGE = "The due date cannot be before the start date.";
const REVIEWER_IS_ASSIGNEE_MESSAGE = "The reviewer cannot be the assignee.";

function datesInOrder(value: { startDate?: string | null; dueDate?: string | null }): boolean {
  return (
    value.startDate === undefined ||
    value.startDate === null ||
    value.dueDate === undefined ||
    value.dueDate === null ||
    value.startDate <= value.dueDate
  );
}

/**
 * `POST /api/v1/projects/:projectId/tasks` body. Strict: any other field
 * (status, creator, version) is a field error. The task is always created in
 * `backlog`; absent fields keep their column defaults (P2, no dates, nobody).
 */
export const createTaskRequestSchema = z
  .strictObject({
    title: titleSchema,
    description: descriptionSchema.optional(),
    priority: taskPrioritySchema.optional(),
    startDate: calendarDateSchema.nullable().optional(),
    dueDate: calendarDateSchema.nullable().optional(),
    assigneeUserId: identifierSchema.nullable().optional(),
    reviewerUserId: identifierSchema.nullable().optional(),
  })
  .refine(datesInOrder, { path: ["dueDate"], message: DATE_ORDER_MESSAGE })
  .refine(
    (value) =>
      value.reviewerUserId === undefined ||
      value.reviewerUserId === null ||
      value.reviewerUserId !== value.assigneeUserId,
    { path: ["reviewerUserId"], message: REVIEWER_IS_ASSIGNEE_MESSAGE },
  );
export type CreateTaskInput = z.input<typeof createTaskRequestSchema>;
export type CreateTaskRequest = z.output<typeof createTaskRequestSchema>;

/**
 * `PATCH /api/v1/tasks/:taskId` body: `expectedVersion` plus at least one
 * editable field. A date or the reviewer is cleared with `null`.
 */
export const updateTaskRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    title: titleSchema.optional(),
    description: descriptionSchema.optional(),
    priority: taskPrioritySchema.optional(),
    startDate: calendarDateSchema.nullable().optional(),
    dueDate: calendarDateSchema.nullable().optional(),
    reviewerUserId: identifierSchema.nullable().optional(),
  })
  .refine((value) => TASK_EDITABLE_FIELDS.some((field) => value[field] !== undefined), {
    message: "Change at least one field.",
  })
  .refine(datesInOrder, { path: ["dueDate"], message: DATE_ORDER_MESSAGE });
export type UpdateTaskInput = z.input<typeof updateTaskRequestSchema>;
export type UpdateTaskRequest = z.output<typeof updateTaskRequestSchema>;

/** `PUT /api/v1/tasks/:taskId/assignee` body; `null` unassigns (only in `backlog`). */
export const assignTaskRequestSchema = z.strictObject({
  assigneeUserId: identifierSchema.nullable(),
  expectedVersion: expectedVersionSchema,
});
export type AssignTaskInput = z.input<typeof assignTaskRequestSchema>;

/** A person shown with a task: user id and display name, never the email. */
export const taskPersonSchema = z.strictObject({ id: z.string().min(1), name: z.string() });
export type TaskPerson = z.infer<typeof taskPersonSchema>;

const versionSchema = z.number().int().min(1);

/** Field allowlist of one list row. */
const taskListItemShape = {
  id: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  status: taskStatusSchema,
  priority: taskPrioritySchema,
  assignee: taskPersonSchema.nullable(),
  reviewer: taskPersonSchema.nullable(),
  startDate: calendarDateSchema.nullable(),
  dueDate: calendarDateSchema.nullable(),
  /** An unresolved blocker on a task that is not `done` or `canceled`; never a status. */
  blocked: z.boolean(),
  /** The assignee is no longer an active member (`B02-L2-04`). */
  needsReassignment: z.boolean(),
  updatedAt: utcInstantSchema,
  version: versionSchema,
};

export const taskListItemSchema = z.strictObject(taskListItemShape);
export type TaskListItem = z.infer<typeof taskListItemSchema>;

export const taskChecklistItemSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1),
  /** A required item is an acceptance criterion (`B02-L2-07`). */
  required: z.boolean(),
  position: z.number().int().min(0),
  completedAt: utcInstantSchema.nullable(),
  completedBy: taskPersonSchema.nullable(),
  version: versionSchema,
});
export type TaskChecklistItem = z.infer<typeof taskChecklistItemSchema>;

/** Metadata of the pinned file revision of a file evidence item; never the storage key. */
export const taskEvidenceFileSchema = z.strictObject({
  fileId: z.string().min(1),
  revisionId: z.string().min(1),
  revisionNumber: z.number().int().min(1),
  filename: z.string().min(1),
  contentType: z.string().min(1),
  byteSize: z.number().int().min(0),
  /** The file was tombstoned; the evidence row stays (append-only). */
  deleted: z.boolean(),
});

/**
 * GitHub source of an evidence row (`B05-L2-04`): the TASK-122 provenance as a
 * reader shows it. `sourceState` is any text and `url` is `null` when the
 * stored link is outside the repository allowlist, so one odd stored row never
 * makes the whole task unreadable. While `accepted` is `null` the row is
 * candidate evidence and counts for nothing (DEC-022).
 */
export const taskEvidenceProvenanceSchema = z.strictObject({
  ...evidenceProvenanceSchema.shape,
  /** One of `EVIDENCE_SOURCE_STATES`; a reader shows any other value as it is. */
  sourceState: z.string().min(1),
  url: githubUrlSchema.nullable(),
});
export type TaskEvidenceProvenance = z.infer<typeof taskEvidenceProvenanceSchema>;

export const taskEvidenceItemSchema = z.strictObject({
  id: z.string().min(1),
  kind: z.enum(["file_revision", "external_url"]),
  label: z.string(),
  url: z.string().nullable(),
  file: taskEvidenceFileSchema.nullable(),
  addedBy: taskPersonSchema,
  createdAt: utcInstantSchema,
  withdrawnAt: utcInstantSchema.nullable(),
  version: versionSchema,
  /** Only on evidence a GitHub delivery attached; absent on evidence a person added. */
  provenance: taskEvidenceProvenanceSchema.optional(),
});
export type TaskEvidenceItem = z.infer<typeof taskEvidenceItemSchema>;

export const taskBlockerSummarySchema = z.strictObject({
  id: z.string().min(1),
  status: z.enum(["open", "mitigating", "resolved"]),
  impact: z.string().min(1),
  required: z.boolean(),
  critical: z.boolean(),
  owner: taskPersonSchema,
  followUpDate: calendarDateSchema,
  createdAt: utcInstantSchema,
});
export type TaskBlockerSummary = z.infer<typeof taskBlockerSummarySchema>;

/**
 * What the caller's role allows on this task now (`TASK-003` rules,
 * `B02-L2-02`, `B02-L2-04`, `B02-L2-05`). `transitions` lists the targets the
 * role may request; evidence, checklist and blocker gates are decided when
 * the transition is sent. Everything is empty on a closed project.
 */
export const taskAllowedActionsSchema = z.strictObject({
  edit: z.array(z.enum(TASK_EDITABLE_FIELDS)),
  assign: z.boolean(),
  unassign: z.boolean(),
  transitions: z.array(taskStatusSchema),
  /**
   * The caller may raise a blocker now (TASK-083): blocker authority
   * (`canRaiseBlocker`: assignee, designated reviewer or leader) on a task
   * that is not `done` or `canceled`.
   */
  raiseBlocker: z.boolean(),
  /**
   * The caller may add and remove this task's dependencies and override an
   * incomplete predecessor on `Start` (leaders, `B03-L2-06`).
   */
  manageDependencies: z.boolean(),
});
export type TaskAllowedActions = z.infer<typeof taskAllowedActionsSchema>;

/** The task on the other end of a finish-to-start dependency (`B03-L2-06`). */
export const taskDependencyTaskSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  status: taskStatusSchema,
  /** Its version, for a `DELETE` sent on the successor. */
  version: versionSchema,
});
export type TaskDependencyTask = z.infer<typeof taskDependencyTaskSchema>;

/** One dependency seen from a task: its id and the task on the other end. */
export const taskDependencyLinkSchema = z.strictObject({
  dependencyId: z.string().min(1),
  task: taskDependencyTaskSchema,
});
export type TaskDependencyLink = z.infer<typeof taskDependencyLinkSchema>;

/** The milestone a task is linked to (at most one, `B03-L2-05`). */
export const taskMilestoneLinkSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.enum(MILESTONE_STATUSES),
  /** A required link gates the milestone's verification. */
  required: z.boolean(),
});
export type TaskMilestoneLink = z.infer<typeof taskMilestoneLinkSchema>;

/** Field allowlist of the detail: the list row plus text, history fields and child records. */
export const taskDetailSchema = z.strictObject({
  ...taskListItemShape,
  /** Name of the task's project, read under the same visibility rule as the task. */
  projectName: z.string().min(1),
  description: z.string(),
  createdBy: taskPersonSchema,
  statusChangedAt: utcInstantSchema,
  createdAt: utcInstantSchema,
  /** Ordered by position, then id. */
  checklist: z.array(taskChecklistItemSchema),
  /** Oldest first, withdrawn items included. */
  evidence: z.array(taskEvidenceItemSchema),
  /** Oldest first, resolved blockers included. */
  blockers: z.array(taskBlockerSummarySchema),
  /** Tasks that must finish before this one starts, oldest link first. */
  predecessors: z.array(taskDependencyLinkSchema),
  /** Tasks that wait for this one, oldest link first. */
  successors: z.array(taskDependencyLinkSchema),
  milestone: taskMilestoneLinkSchema.nullable(),
  allowedActions: taskAllowedActionsSchema,
});
export type TaskDetail = z.infer<typeof taskDetailSchema>;

export const taskListResponseSchema = pageSchema(taskListItemSchema);
export type TaskListResponse = z.infer<typeof taskListResponseSchema>;

export const taskDetailResponseSchema = z.strictObject({ ok: z.literal(true), task: taskDetailSchema });
export type TaskDetailResponse = z.infer<typeof taskDetailResponseSchema>;

/** Create, edit and assignment (and their idempotent replays). */
export const taskCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  task: taskDetailSchema,
  version: versionSchema,
  mutationId: z.string().min(1),
});
export type TaskCommandResponse = z.infer<typeof taskCommandResponseSchema>;

export const taskActivityItemSchema = z.strictObject({
  id: z.string().min(1),
  kind: z.enum([
    "created",
    "updated",
    "assigned",
    "status_changed",
    "checklist_changed",
    "evidence_added",
    "evidence_withdrawn",
    "blocker_raised",
    "blocker_updated",
    "blocker_resolved",
    "dependency_added",
    "dependency_removed",
    "dependency_override",
    "dependency_invalidated",
  ]),
  actor: taskPersonSchema,
  fromStatus: taskStatusSchema.nullable(),
  toStatus: taskStatusSchema.nullable(),
  reason: z.string().nullable(),
  createdAt: utcInstantSchema,
});
export type TaskActivityItem = z.infer<typeof taskActivityItemSchema>;

/** `GET /api/v1/tasks/:taskId/activity`: newest first. */
export const taskActivityResponseSchema = pageSchema(taskActivityItemSchema);
export type TaskActivityResponse = z.infer<typeof taskActivityResponseSchema>;

/**
 * `GET /api/v1/projects/:projectId/people`: active members who see the
 * project (assignee, reviewer and mention candidates), by name then id;
 * names only, never an email.
 */
export const projectPeopleResponseSchema = pageSchema(taskPersonSchema);
export type ProjectPeopleResponse = z.infer<typeof projectPeopleResponseSchema>;

/**
 * `GET /api/v1/projects/:projectId/tasks` filters as they arrive in the URL
 * (`limit` and `cursor` are read by the shared page request): `status`
 * repeats, `priority` is `0`–`3`, `q` matches when `normalizeName(q)` occurs
 * in the stored normalized title.
 */
export const taskListFiltersQuerySchema = z.object({
  status: z.array(taskStatusSchema).max(TASK_STATUSES.length).optional(),
  assigneeUserId: identifierSchema.optional(),
  priority: z
    .enum(["0", "1", "2", "3"], "Choose a priority from 0 to 3.")
    .transform((value) => Number(value) as TaskPriority)
    .optional(),
  q: z.string().max(TASK_SEARCH_MAX_LENGTH, `Use at most ${TASK_SEARCH_MAX_LENGTH} characters.`).optional(),
});
export type TaskListFiltersQuery = z.output<typeof taskListFiltersQuerySchema>;

/** Task list filters as a client holds them. */
export interface TaskListFilters {
  status?: readonly TaskStatus[];
  assigneeUserId?: string;
  priority?: TaskPriority;
  q?: string;
}

/** Statuses deduplicated in `TASK_STATUSES` order, so equal sets give equal URLs and cursor bindings. */
export function canonicalTaskStatuses(statuses: readonly TaskStatus[]): TaskStatus[] {
  return TASK_STATUSES.filter((status) => statuses.includes(status));
}

/**
 * Query string for `GET /api/v1/projects/:projectId/tasks` from filters and
 * an optional cursor. Empty search text and absent filters are omitted.
 */
export function taskListQueryString(
  filters: TaskListFilters,
  page: { cursor?: string | null; limit?: number } = {},
): string {
  const params: [name: string, value: string][] = [];
  for (const status of canonicalTaskStatuses(filters.status ?? [])) {
    params.push(["status", status]);
  }
  if (filters.assigneeUserId) {
    params.push(["assigneeUserId", filters.assigneeUserId]);
  }
  if (filters.priority !== undefined) {
    params.push(["priority", String(filters.priority)]);
  }
  const q = filters.q?.trim();
  if (q) {
    params.push(["q", q]);
  }
  if (page.limit !== undefined) {
    params.push(["limit", String(page.limit)]);
  }
  if (page.cursor) {
    params.push(["cursor", page.cursor]);
  }
  // The shared package has no DOM types, so no URLSearchParams.
  const query = params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&");
  return query === "" ? "" : `?${query}`;
}

/** Query string carrying only a cursor and limit (activity and people pages). */
export function pageQueryString(page: { cursor?: string | null; limit?: number } = {}): string {
  return taskListQueryString({}, page);
}

// TASK-063 transitions, evidence and checklist (`api.tasks`, AC-03, AC-05,
// DEC-022, `B02-L2-06`–`08`).

export const TASK_REASON_MAX_LENGTH = 1000;
export const TASK_CHECKLIST_LABEL_MAX_LENGTH = 200;
export const TASK_EVIDENCE_URL_MAX_LENGTH = 2048;
export const TASK_EVIDENCE_LABEL_MAX_LENGTH = 200;

/**
 * Task statuses in which evidence and checklist items may change: the set is
 * frozen once the task is submitted (`in_review`), accepted or canceled
 * (`B02-L2-07`, `B02-L2-08`).
 */
export const TASK_EDITABLE_ITEM_STATUSES = ["backlog", "ready", "in_progress"] as const satisfies readonly TaskStatus[];

/** `TRANSITION_REJECTED` refinements of a transition, evidence or checklist write (`reason` in the envelope). */
export const TASK_FLOW_REJECTION_REASONS = {
  /** The requested status is not reachable from the current one. */
  transitionNotAllowed: "TRANSITION_NOT_ALLOWED",
  /** Submitting needs at least one ready evidence item (DEC-022). */
  evidenceRequired: "EVIDENCE_REQUIRED",
  /** `Done` needs every required checklist item complete (`B02-L2-07`). */
  criteriaNotSatisfied: "CRITERIA_NOT_SATISFIED",
  /** `Done` is refused while a required or critical blocker is unresolved. */
  requiredBlockerOpen: "REQUIRED_BLOCKER_OPEN",
  /** The project is `completed` or `canceled` (`B02-L2-05`). */
  projectClosed: TASK_PROJECT_CLOSED_REASON,
  /** Evidence and checklist are locked in `in_review`, `done` and `canceled`. */
  taskLocked: "TASK_LOCKED",
  /** The evidence item is already withdrawn. */
  evidenceWithdrawn: "EVIDENCE_WITHDRAWN",
  /** Only GitHub evidence can be accepted; this row was added by a person (TASK-129). */
  evidenceNotCandidate: "EVIDENCE_NOT_CANDIDATE",
  /**
   * `Start` with a predecessor that is not `done` or `canceled`; a leader may
   * send `dependencyOverrideReason` (`B03-L2-06`).
   */
  dependencyIncomplete: "DEPENDENCY_INCOMPLETE",
} as const;
export type TaskFlowRejectionReason = (typeof TASK_FLOW_REJECTION_REASONS)[keyof typeof TASK_FLOW_REJECTION_REASONS];

/** C0 and C1 control characters and lone surrogates; never part of a URL or a one-line label. */
// eslint-disable-next-line no-control-regex
const CONTROL_OR_LONE_SURROGATE_PATTERN = /[\u0000-\u001F\u007F-\u009F]|\p{Cs}/u;

const NO_CONTROL_CHARACTER_MESSAGE = "Remove control characters.";

const reasonSchema = z
  .string("Enter a reason.")
  .max(TASK_REASON_MAX_LENGTH, `Use at most ${TASK_REASON_MAX_LENGTH} characters.`);

/**
 * `POST /api/v1/tasks/:taskId/transitions` body. `reason` is required to
 * reopen or cancel, optional when requesting changes, and ignored otherwise.
 */
export const transitionTaskRequestSchema = z.strictObject({
  to: taskStatusSchema,
  reason: reasonSchema.optional(),
  /**
   * `Start` only, leaders only (`B03-L2-06`): starts the task although a
   * predecessor is incomplete and records a `dependency_override` activity.
   */
  dependencyOverrideReason: reasonSchema
    .trim()
    .min(1, "Enter a reason for the override.")
    .optional(),
  expectedVersion: expectedVersionSchema,
});
export type TransitionTaskInput = z.input<typeof transitionTaskRequestSchema>;
export type TransitionTaskRequest = z.output<typeof transitionTaskRequestSchema>;

const evidenceLabelSchema = z
  .string()
  .trim()
  .max(TASK_EVIDENCE_LABEL_MAX_LENGTH, `Use at most ${TASK_EVIDENCE_LABEL_MAX_LENGTH} characters.`)
  .refine((value) => !CONTROL_OR_LONE_SURROGATE_PATTERN.test(value), NO_CONTROL_CHARACTER_MESSAGE);

/**
 * An absolute http(s) URL of at most 2048 characters that `isReadyEvidence`
 * accepts (a host, no whitespace, no user info) and with no control
 * character (the SQL ready-evidence rule cannot see past a NUL).
 */
export const evidenceUrlSchema = z
  .string("Enter an http or https URL.")
  .min(1, "Enter an http or https URL.")
  .max(TASK_EVIDENCE_URL_MAX_LENGTH, `Use at most ${TASK_EVIDENCE_URL_MAX_LENGTH} characters.`)
  .refine((value) => !CONTROL_OR_LONE_SURROGATE_PATTERN.test(value), NO_CONTROL_CHARACTER_MESSAGE)
  .refine((url) => isReadyEvidence({ kind: "external_url", url }), "Enter an http or https URL.");

/**
 * `POST /api/v1/tasks/:taskId/evidence` body (`Idempotency-Key` header): an
 * external URL, or a revision of a live file the caller uploaded.
 */
export const addTaskEvidenceRequestSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("external_url"),
      url: evidenceUrlSchema,
      label: evidenceLabelSchema.optional(),
    }),
    z.strictObject({
      kind: z.literal("file_revision"),
      fileRevisionId: identifierSchema,
      label: evidenceLabelSchema.optional(),
    }),
  ],
  "Choose external_url or file_revision.",
);
export type AddTaskEvidenceInput = z.input<typeof addTaskEvidenceRequestSchema>;
export type AddTaskEvidenceRequest = z.output<typeof addTaskEvidenceRequestSchema>;

/** `POST /api/v1/tasks/:taskId/evidence/:evidenceId/withdraw` body: the evidence version last read. */
export const withdrawTaskEvidenceRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type WithdrawTaskEvidenceInput = z.input<typeof withdrawTaskEvidenceRequestSchema>;

/** `POST /api/v1/tasks/:taskId/evidence/:evidenceId/accept` body: the evidence version last read. */
export const acceptTaskEvidenceRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type AcceptTaskEvidenceInput = z.input<typeof acceptTaskEvidenceRequestSchema>;

const checklistLabelSchema = z
  .string("Enter a checklist item.")
  .trim()
  .min(1, "Enter a checklist item.")
  .max(TASK_CHECKLIST_LABEL_MAX_LENGTH, `Use at most ${TASK_CHECKLIST_LABEL_MAX_LENGTH} characters.`)
  .refine((value) => !CONTROL_OR_LONE_SURROGATE_PATTERN.test(value), NO_CONTROL_CHARACTER_MESSAGE);

const checklistPositionSchema = z
  .number("Send a position from 0.")
  .int("Send a position from 0.")
  .min(0, "Send a position from 0.")
  .max(Number.MAX_SAFE_INTEGER, "Send a smaller position.");

/**
 * `POST /api/v1/tasks/:taskId/checklist` body (leaders, `B02-L2-07`). A
 * required item is an acceptance criterion. Without `position` the item goes
 * after the last one.
 */
export const createChecklistItemRequestSchema = z.strictObject({
  label: checklistLabelSchema,
  required: z.boolean("Send true or false.").optional(),
  position: checklistPositionSchema.optional(),
});
export type CreateChecklistItemInput = z.input<typeof createChecklistItemRequestSchema>;
export type CreateChecklistItemRequest = z.output<typeof createChecklistItemRequestSchema>;

/** Checklist fields only a leader may change; `completed` may also be toggled by the assignee. */
export const CHECKLIST_LEADER_FIELDS = ["label", "required", "position"] as const;

/**
 * `PATCH /api/v1/tasks/:taskId/checklist/:itemId` body: the item version last
 * read plus at least one change.
 */
export const updateChecklistItemRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    label: checklistLabelSchema.optional(),
    required: z.boolean("Send true or false.").optional(),
    position: checklistPositionSchema.optional(),
    completed: z.boolean("Send true or false.").optional(),
  })
  .refine(
    (value) => [...CHECKLIST_LEADER_FIELDS, "completed" as const].some((field) => value[field] !== undefined),
    { path: ["body"], message: "Change at least one field." },
  );
export type UpdateChecklistItemInput = z.input<typeof updateChecklistItemRequestSchema>;
export type UpdateChecklistItemRequest = z.output<typeof updateChecklistItemRequestSchema>;

/**
 * `DELETE /api/v1/tasks/:taskId/checklist/:itemId` body: the TASK version last
 * read (a delete is a write on the task, so it bumps the task version).
 */
export const deleteChecklistItemRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type DeleteChecklistItemInput = z.input<typeof deleteChecklistItemRequestSchema>;

/**
 * Evidence add, withdraw and accept, checklist create and edit (and their replays):
 * the task as it is now, the written item's id and the item's new version.
 */
export const taskItemCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  task: taskDetailSchema,
  itemId: z.string().min(1),
  version: versionSchema,
  mutationId: z.string().min(1),
});
export type TaskItemCommandResponse = z.infer<typeof taskItemCommandResponseSchema>;

// TASK-083 finish-to-start dependencies and reopen invalidation (`api.tasks`,
// `domain.task-dependencies`, AC-03, `B03-L2-06`).

/**
 * Upper bound of transitive `done`/`in_review` successors one reopen moves
 * back to `in_progress` in its single guarded composite; more is `422`
 * before any write.
 */
export const TASK_REOPEN_MAX_SUCCESSORS = 20;

/**
 * `POST /api/v1/tasks/:taskId/dependencies` body (leaders): `:taskId` is the
 * successor, `predecessorTaskId` a task of the same project that must finish
 * first; `expectedVersion` is the successor's version.
 */
export const createTaskDependencyRequestSchema = z.strictObject({
  predecessorTaskId: identifierSchema,
  expectedVersion: expectedVersionSchema,
});
export type CreateTaskDependencyInput = z.input<typeof createTaskDependencyRequestSchema>;

/**
 * `DELETE /api/v1/tasks/:taskId/dependencies/:dependencyId` body (leaders):
 * `:taskId` is the successor and `expectedVersion` its version.
 */
export const deleteTaskDependencyRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type DeleteTaskDependencyInput = z.input<typeof deleteTaskDependencyRequestSchema>;

/** One dependency of a project's list, with what the caller may do with it. */
export const projectDependencyItemSchema = z.strictObject({
  id: z.string().min(1),
  predecessor: taskDependencyTaskSchema,
  successor: taskDependencyTaskSchema,
  createdAt: utcInstantSchema,
  allowedActions: z.strictObject({ remove: z.boolean() }),
});
export type ProjectDependencyItem = z.infer<typeof projectDependencyItemSchema>;

/** `GET /api/v1/projects/:projectId/dependencies`: oldest link first (`created_at`, then id). */
export const projectDependencyListResponseSchema = pageSchema(projectDependencyItemSchema);
export type ProjectDependencyListResponse = z.infer<typeof projectDependencyListResponseSchema>;
