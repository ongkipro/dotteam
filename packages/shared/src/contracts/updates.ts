// Shared project update and daily check-in contract (`api.updates`,
// TASK-064, AC-04, `B02-L2-15`, `B02-L2-16`): the update create, edit and
// post requests, the suggestion query, the check-in request, and the update,
// revision, suggestion and check-in response allowlists. Used by the Worker
// routes and the web client (docs/spec/07 §Shared service and data contract,
// DEC-013 WIB dates, DEC-022 no duplicate reporting). Narrative text is
// plain text, stored and returned verbatim; never render it as HTML or
// Markdown. Completed tasks and check-in tasks are references to task rows,
// never retyped text.
import { z } from "zod";
import { calendarDaysBetween, isCalendarDate, type CalendarDate } from "../time/index";
import { pageSchema } from "./common";

export const PROJECT_UPDATE_STATUSES = ["draft", "posted"] as const;
export type ProjectUpdateStatus = (typeof PROJECT_UPDATE_STATUSES)[number];

/** Task statuses a check-in reference or a suggestion may show. */
export const UPDATE_TASK_STATUSES = ["backlog", "ready", "in_progress", "in_review", "done", "canceled"] as const;

/** Summary, active work and next steps: UTF-16 code units (the D1 CHECK allows as many characters). */
export const UPDATE_TEXT_MAX_LENGTH = 4000;
/** `periodEnd` is at most this many calendar days after `periodStart` (`B02-L2-15`). */
export const UPDATE_PERIOD_MAX_DAYS = 31;
/**
 * Completed-task references per update, and per add or remove list of one
 * edit: an amendment writes at most 24 deletes, 24 inserts and one revision,
 * inside the guard's 50 child statements.
 */
export const UPDATE_COMPLETED_TASKS_MAX = 24;
/** Upper bound of update, project, task and user ids (the guard's identifier limit). */
export const UPDATE_ID_MAX_LENGTH = 128;
/** Revisions returned with one update, newest first; `revisionCount` counts all. */
export const UPDATE_REVISIONS_MAX = 50;
/** Done tasks and open blockers returned by the suggestion read, each. */
export const UPDATE_SUGGESTIONS_MAX = 100;

export const CHECKIN_NOTE_MAX_LENGTH = 1000;
/**
 * Auto-listed tasks per check-in (most recent status change first): an
 * amendment rewrites each reference as one delete and one insert, inside the
 * guard's 50 child statements.
 */
export const CHECKIN_AUTO_LIST_MAX = 25;
/** The in-app check-in prompt opens at 16:30 WIB, Monday to Friday (`B02-L2-16`, DEC-022). */
export const CHECKIN_PROMPT_OPENS_AT_WIB_MINUTES = 16 * 60 + 30;

/** `TRANSITION_REJECTED` refinement: a posted update is posted only once (amend with `PATCH`). */
export const UPDATE_ALREADY_POSTED_REASON = "UPDATE_ALREADY_POSTED";

/** `VERSION_CONFLICT` refinements of `PUT /api/v1/checkins/today`. */
export const CHECKIN_CONFLICT_REASONS = {
  /** Today's check-in exists: amend it with its `expectedVersion`. */
  alreadySubmitted: "CHECKIN_ALREADY_SUBMITTED",
  /** `expectedVersion` was sent, but there is no check-in for today's WIB date. */
  notSubmitted: "CHECKIN_NOT_SUBMITTED",
} as const;

export const UPDATE_PERIOD_ORDER_MESSAGE = "The period cannot end before it starts.";
export const UPDATE_PERIOD_LENGTH_MESSAGE = `Choose a period of at most ${UPDATE_PERIOD_MAX_DAYS} days.`;
export const UPDATE_SUMMARY_EMPTY_MESSAGE = "Write a summary.";
export const UPDATE_TEXT_TOO_LONG_MESSAGE = `Use at most ${UPDATE_TEXT_MAX_LENGTH} characters.`;
export const UPDATE_TEXT_CONTROL_MESSAGE = "Remove control characters other than tabs and line breaks.";
export const UPDATE_TEXT_MALFORMED_MESSAGE = "Remove characters that are not valid text.";
export const UPDATE_COMPLETED_TASKS_TOO_MANY_MESSAGE = `Reference at most ${UPDATE_COMPLETED_TASKS_MAX} completed tasks.`;
export const UPDATE_TASK_REPEATED_MESSAGE = "Reference each task only once.";
export const UPDATE_NO_CHANGE_MESSAGE = "Change at least one field.";
export const CHECKIN_NOTE_TOO_LONG_MESSAGE = `Use at most ${CHECKIN_NOTE_MAX_LENGTH} characters.`;

const identifierSchema = z
  .string("Choose a value.")
  .min(1, "Choose a value.")
  .max(UPDATE_ID_MAX_LENGTH, `Use at most ${UPDATE_ID_MAX_LENGTH} characters.`);

/** Version the client last read; a stale value is `409 VERSION_CONFLICT`. */
const expectedVersionSchema = z
  .number("Send the version you last loaded.")
  .int("Send the version you last loaded.")
  .min(1, "Send the version you last loaded.");

/** `YYYY-MM-DD` real calendar day in WIB (DEC-013). */
const calendarDateSchema = z
  .string("Use a calendar date in the form YYYY-MM-DD.")
  .refine(isCalendarDate, "Use a calendar date in the form YYYY-MM-DD.");

/** ASCII control characters other than tab, line feed and carriage return. */
// eslint-disable-next-line no-control-regex
const NON_TEXT_CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** A lone UTF-16 surrogate, which could not be stored and returned verbatim. */
const LONE_SURROGATE_PATTERN = /\p{Cs}/u;

/** Plain text of at most `max` UTF-16 code units, well formed, without control characters; never changed. */
function plainTextSchema(max: number, tooLongMessage: string) {
  return z
    .string("Send text.")
    .max(max, tooLongMessage)
    .refine((text) => !NON_TEXT_CONTROL_PATTERN.test(text), UPDATE_TEXT_CONTROL_MESSAGE)
    .refine((text) => !LONE_SURROGATE_PATTERN.test(text), UPDATE_TEXT_MALFORMED_MESSAGE);
}

/** 1-4000 code units with at least one non-space character. */
export const updateSummarySchema = plainTextSchema(UPDATE_TEXT_MAX_LENGTH, UPDATE_TEXT_TOO_LONG_MESSAGE).refine(
  (text) => /\S/.test(text),
  UPDATE_SUMMARY_EMPTY_MESSAGE,
);
/** Active work and next steps: 0-4000 code units. */
export const updateSectionSchema = plainTextSchema(UPDATE_TEXT_MAX_LENGTH, UPDATE_TEXT_TOO_LONG_MESSAGE);
/** A check-in note: 0-1000 code units. */
export const checkinNoteSchema = plainTextSchema(CHECKIN_NOTE_MAX_LENGTH, CHECKIN_NOTE_TOO_LONG_MESSAGE);

function taskIdListSchema() {
  return z
    .array(identifierSchema, "Send a list of task ids.")
    .max(UPDATE_COMPLETED_TASKS_MAX, UPDATE_COMPLETED_TASKS_TOO_MANY_MESSAGE)
    .refine((ids) => new Set(ids).size === ids.length, UPDATE_TASK_REPEATED_MESSAGE);
}

/**
 * The period rule (`B02-L2-15`): `periodStart` ≤ `periodEnd`, at most 31
 * calendar days apart. `null` when it holds, else the message for
 * `periodEnd`. Both are valid `YYYY-MM-DD` WIB dates.
 */
export function updatePeriodProblem(periodStart: CalendarDate, periodEnd: CalendarDate): string | null {
  const days = calendarDaysBetween(periodStart, periodEnd);
  if (days < 0) {
    return UPDATE_PERIOD_ORDER_MESSAGE;
  }
  return days > UPDATE_PERIOD_MAX_DAYS ? UPDATE_PERIOD_LENGTH_MESSAGE : null;
}

function periodHolds(value: { periodStart?: string; periodEnd?: string }): boolean {
  return (
    value.periodStart === undefined ||
    value.periodEnd === undefined ||
    !isCalendarDate(value.periodStart) ||
    !isCalendarDate(value.periodEnd) ||
    updatePeriodProblem(value.periodStart, value.periodEnd) === null
  );
}

/** The period problem of a parsed value, or the order message as a fallback for `refine`. */
function periodMessage(value: { periodStart?: string; periodEnd?: string }): string {
  return value.periodStart !== undefined && value.periodEnd !== undefined
    ? (updatePeriodProblem(value.periodStart, value.periodEnd) ?? UPDATE_PERIOD_ORDER_MESSAGE)
    : UPDATE_PERIOD_ORDER_MESSAGE;
}

/**
 * `POST /api/v1/projects/:projectId/updates` body (`Idempotency-Key`
 * header): a draft visible only to its author. Strict: author, status,
 * project and dates of posting are never accepted. `completedTaskIds` are
 * distinct tasks of that project.
 */
export const createUpdateRequestSchema = z
  .strictObject({
    periodStart: calendarDateSchema,
    periodEnd: calendarDateSchema,
    summary: updateSummarySchema,
    activeWork: updateSectionSchema.default(""),
    nextSteps: updateSectionSchema.default(""),
    completedTaskIds: taskIdListSchema().default([]),
  })
  .superRefine((value, context) => {
    if (!periodHolds(value)) {
      context.addIssue({ code: "custom", path: ["periodEnd"], message: periodMessage(value) });
    }
  });
export type CreateUpdateInput = z.input<typeof createUpdateRequestSchema>;
export type CreateUpdateRequest = z.output<typeof createUpdateRequestSchema>;

const UPDATE_EDIT_FIELDS = [
  "periodStart",
  "periodEnd",
  "summary",
  "activeWork",
  "nextSteps",
  "addCompletedTaskIds",
  "removeCompletedTaskIds",
] as const;

/**
 * `PATCH /api/v1/updates/:updateId` body: the author edits a draft, or
 * amends a posted update (a new revision). Only changed fields plus
 * `expectedVersion`; completed tasks change by explicit add and remove lists,
 * so a retry carries the same payload and replays. There is no `status`: a
 * posted update never returns to `draft`.
 */
export const editUpdateRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    periodStart: calendarDateSchema.optional(),
    periodEnd: calendarDateSchema.optional(),
    summary: updateSummarySchema.optional(),
    activeWork: updateSectionSchema.optional(),
    nextSteps: updateSectionSchema.optional(),
    addCompletedTaskIds: taskIdListSchema().optional(),
    removeCompletedTaskIds: taskIdListSchema().optional(),
  })
  .superRefine((value, context) => {
    if (!UPDATE_EDIT_FIELDS.some((field) => value[field] !== undefined)) {
      context.addIssue({ code: "custom", path: ["body"], message: UPDATE_NO_CHANGE_MESSAGE });
    }
    if (!periodHolds(value)) {
      context.addIssue({ code: "custom", path: ["periodEnd"], message: periodMessage(value) });
    }
    const removed = new Set(value.removeCompletedTaskIds ?? []);
    if ((value.addCompletedTaskIds ?? []).some((taskId) => removed.has(taskId))) {
      context.addIssue({ code: "custom", path: ["addCompletedTaskIds"], message: UPDATE_TASK_REPEATED_MESSAGE });
    }
  });
export type EditUpdateInput = z.input<typeof editUpdateRequestSchema>;
export type EditUpdateRequest = z.output<typeof editUpdateRequestSchema>;

/** `POST /api/v1/updates/:updateId/post` body: posts a draft (revision 1). */
export const postUpdateRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type PostUpdateInput = z.input<typeof postUpdateRequestSchema>;

/** `GET /api/v1/projects/:projectId/updates/suggestions?periodStart&periodEnd`. */
export const updateSuggestionsQuerySchema = z
  .strictObject({ periodStart: calendarDateSchema, periodEnd: calendarDateSchema })
  .superRefine((value, context) => {
    if (!periodHolds(value)) {
      context.addIssue({ code: "custom", path: ["periodEnd"], message: periodMessage(value) });
    }
  });
export type UpdateSuggestionsQuery = z.infer<typeof updateSuggestionsQuerySchema>;

/**
 * `GET /api/v1/projects/:projectId/updates?status`: `posted` (default) lists
 * the project's posted updates; `draft` lists only the caller's own drafts.
 */
export const projectUpdateListQuerySchema = z.strictObject({
  status: z.enum(PROJECT_UPDATE_STATUSES).default("posted"),
});
export type ProjectUpdateListQuery = z.infer<typeof projectUpdateListQuerySchema>;

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
const versionSchema = z.number().int().min(1);
const taskStatusSchema = z.enum(UPDATE_TASK_STATUSES);

/** A person: user id and a non-blank display name, never the email. */
const personSchema = z.strictObject({ id: z.string().min(1), name: z.string().trim().min(1) });
const projectRefSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1) });
const taskRefSchema = z.strictObject({ id: z.string().min(1), title: z.string().min(1) });

/** A completed task an update references, with its live title and status. */
export const updateCompletedTaskSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  status: taskStatusSchema,
});

const projectUpdateShape = {
  id: z.string().min(1),
  project: projectRefSchema,
  author: personSchema,
  status: z.enum(PROJECT_UPDATE_STATUSES),
  periodStart: calendarDateSchema,
  periodEnd: calendarDateSchema,
  /** Verbatim plain text. */
  summary: z.string().min(1),
  activeWork: z.string(),
  nextSteps: z.string(),
  /** Ordered by title, then id. */
  completedTasks: z.array(updateCompletedTaskSchema),
  postedAt: utcInstantSchema.nullable(),
  /** Set by the first amendment of a posted update, then by each later one. */
  amendedAt: utcInstantSchema.nullable(),
  /** 0 for a draft; 1 after posting, plus one per amendment. */
  revisionCount: z.number().int().min(0),
  createdAt: utcInstantSchema,
  updatedAt: utcInstantSchema,
  version: versionSchema,
};

/** Field allowlist of one update in a list. */
export const projectUpdateSchema = z.strictObject(projectUpdateShape);
export type ProjectUpdate = z.infer<typeof projectUpdateSchema>;

/** The readable copy appended on each post and amendment. */
export const projectUpdateRevisionSchema = z.strictObject({
  revisionNumber: z.number().int().min(1),
  periodStart: calendarDateSchema,
  periodEnd: calendarDateSchema,
  summary: z.string().min(1),
  activeWork: z.string(),
  nextSteps: z.string(),
  createdAt: utcInstantSchema,
});
export type ProjectUpdateRevision = z.infer<typeof projectUpdateRevisionSchema>;

/** `GET /api/v1/updates/:updateId`: the update with its newest revisions first. */
export const projectUpdateDetailSchema = z.strictObject({
  ...projectUpdateShape,
  revisions: z.array(projectUpdateRevisionSchema).max(UPDATE_REVISIONS_MAX),
});
export type ProjectUpdateDetail = z.infer<typeof projectUpdateDetailSchema>;

export const projectUpdateDetailResponseSchema = z.strictObject({
  ok: z.literal(true),
  update: projectUpdateDetailSchema,
});
export type ProjectUpdateDetailResponse = z.infer<typeof projectUpdateDetailResponseSchema>;

/** Posted updates newest first (a draft list: newest created first). */
export const projectUpdateListResponseSchema = pageSchema(projectUpdateSchema);
export type ProjectUpdateListResponse = z.infer<typeof projectUpdateListResponseSchema>;

/** Create, edit, amend and post (and their idempotent replays). */
export const updateCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  update: projectUpdateDetailSchema,
  version: versionSchema,
  mutationId: z.string().min(1),
});
export type UpdateCommandResponse = z.infer<typeof updateCommandResponseSchema>;

/** A task that reached `done` in the period and is still `done`. */
export const updateSuggestedTaskSchema = z.strictObject({
  task: taskRefSchema,
  assignee: personSchema.nullable(),
  /** The task's last `done` transition inside the period. */
  doneAt: utcInstantSchema,
});
export type UpdateSuggestedTask = z.infer<typeof updateSuggestedTaskSchema>;

/** An unresolved blocker of the project, as a live reference. */
export const updateSuggestedBlockerSchema = z.strictObject({
  id: z.string().min(1),
  task: taskRefSchema,
  status: z.enum(["open", "mitigating"]),
  impact: z.string().min(1),
  nextAction: z.string().min(1),
  followUpDate: calendarDateSchema,
  required: z.boolean(),
  critical: z.boolean(),
  owner: personSchema,
});
export type UpdateSuggestedBlocker = z.infer<typeof updateSuggestedBlockerSchema>;

/** Suggestions for an update composer, read from records (`B02-L2-15`); nothing is written. */
export const updateSuggestionsResponseSchema = z.strictObject({
  ok: z.literal(true),
  periodStart: calendarDateSchema,
  periodEnd: calendarDateSchema,
  /** Latest `done` first; at most `UPDATE_SUGGESTIONS_MAX`. */
  completedTasks: z.array(updateSuggestedTaskSchema),
  completedTasksTruncated: z.boolean(),
  /** Soonest follow-up first; at most `UPDATE_SUGGESTIONS_MAX`. */
  openBlockers: z.array(updateSuggestedBlockerSchema),
  openBlockersTruncated: z.boolean(),
});
export type UpdateSuggestionsResponse = z.infer<typeof updateSuggestionsResponseSchema>;

/**
 * `PUT /api/v1/checkins/today` body (`Idempotency-Key` header). Creates
 * today's check-in, or amends it with `expectedVersion`. The task list is
 * never sent: the server stores today's auto list (`B02-L2-16`).
 */
export const putCheckinRequestSchema = z.strictObject({
  note: checkinNoteSchema.default(""),
  expectedVersion: expectedVersionSchema.optional(),
});
export type PutCheckinInput = z.input<typeof putCheckinRequestSchema>;
export type PutCheckinRequest = z.output<typeof putCheckinRequestSchema>;

/** `GET /api/v1/checkins?userId&cursor&limit`. */
export const checkinListQuerySchema = z.strictObject({ userId: identifierSchema });
export type CheckinListQuery = z.infer<typeof checkinListQuerySchema>;

/** A task whose status changed that WIB day, with the status it reached. */
export const checkinTaskSchema = z.strictObject({
  task: taskRefSchema,
  project: projectRefSchema,
  toStatus: taskStatusSchema,
});
export type CheckinTask = z.infer<typeof checkinTaskSchema>;

/** One auto-list entry of today: a stored check-in task plus when its status last changed. */
export const checkinAutoListItemSchema = z.strictObject({
  ...checkinTaskSchema.shape,
  changedAt: utcInstantSchema,
});
export type CheckinAutoListItem = z.infer<typeof checkinAutoListItemSchema>;

/** One check-in; `tasks` holds only references the reader can see now, ordered by title, then id. */
export const checkinSchema = z.strictObject({
  id: z.string().min(1),
  user: personSchema,
  wibDate: calendarDateSchema,
  note: z.string(),
  tasks: z.array(checkinTaskSchema),
  createdAt: utcInstantSchema,
  updatedAt: utcInstantSchema,
  version: versionSchema,
});
export type Checkin = z.infer<typeof checkinSchema>;

/** `GET /api/v1/checkins/today`: the server's WIB date, the prompt, the auto list and any check-in. */
export const checkinTodayResponseSchema = z.strictObject({
  ok: z.literal(true),
  wibDate: calendarDateSchema,
  /** From 16:30 WIB Monday to Friday while there is no check-in for `wibDate`. */
  promptOpen: z.boolean(),
  /** Most recent status change first; at most `CHECKIN_AUTO_LIST_MAX`. */
  autoList: z.array(checkinAutoListItemSchema),
  autoListTruncated: z.boolean(),
  checkin: checkinSchema.nullable(),
});
export type CheckinTodayResponse = z.infer<typeof checkinTodayResponseSchema>;

/** Create and amend (and their idempotent replays). */
export const checkinCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  checkin: checkinSchema,
  version: versionSchema,
  mutationId: z.string().min(1),
});
export type CheckinCommandResponse = z.infer<typeof checkinCommandResponseSchema>;

/** Newest WIB date first. */
export const checkinListResponseSchema = pageSchema(checkinSchema);
export type CheckinListResponse = z.infer<typeof checkinListResponseSchema>;
