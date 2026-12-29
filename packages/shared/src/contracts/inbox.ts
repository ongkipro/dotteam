// Shared inbox and My Work contract (`api.inbox`, TASK-065): the inbox list
// query, item, page and count shapes, the mark-read responses, and the My Work
// groups and response. Used by the Worker routes and the web client
// (docs/spec/07 §Shared service and data contract, AC-04, AC-14, `B02-L2-06`,
// `B02-L2-17`, `B02-L2-19`). Inbox items carry ids from the notification and
// titles and names read from the current rows at request time; an item whose
// project the caller cannot see now is never listed or counted. A message item
// (TASK-113, `HM-R4`) has a conversation in place of a project; only a web
// session of a current member of that conversation ever gets one, so an answer
// to a personal token has the shape it always had.
import { z } from "zod";
import { pageSchema } from "./common";
import { conversationRefSchema, MESSAGE_NOTIFICATION_KINDS } from "./conversations";
import { calendarDateSchema } from "./projects";
import { taskListItemSchema } from "./tasks";

/**
 * "Action needed" kinds (`B02-L2-17`; handover and assigned-comment kinds
 * since TASK-076, `B03-L2-08`–`10`); each item carries a derived `resolved`.
 * The workflow run and request kinds of TASK-135 (`KP-R6`) are declared so a
 * client knows them early; no item has one before TASK-198.
 */
export const INBOX_ACTION_KINDS = [
  "task_assigned",
  "review_requested",
  "changes_requested",
  "blocker_assigned",
  "handover_offered",
  "handover_changes_requested",
  "handover_escalated",
  "comment_assigned",
  "workflow_step_assigned",
  "workflow_step_review_requested",
  "workflow_step_returned",
  "workflow_run_failed",
  "request_triage_requested",
  "scope_change_decision_requested",
] as const;
const PROJECT_UPDATE_KINDS = [
  "mentioned",
  "task_accepted",
  "task_reopened",
  "handover_acknowledged",
  "request_decided",
  "scope_change_decided",
] as const;
/**
 * "Updates" kinds (`B02-L2-17`; `handover_acknowledged` since TASK-076, the
 * message kinds since TASK-113); `resolved` is always `null`. The two request
 * kinds of TASK-135 are declared early; no item has one before TASK-198.
 */
export const INBOX_UPDATE_KINDS = [...PROJECT_UPDATE_KINDS, ...MESSAGE_NOTIFICATION_KINDS] as const;
export const INBOX_ITEM_KINDS = [...INBOX_ACTION_KINDS, ...INBOX_UPDATE_KINDS] as const;
export type InboxItemKind = (typeof INBOX_ITEM_KINDS)[number];

export const INBOX_TABS = ["action", "updates"] as const;
export type InboxTab = (typeof INBOX_TABS)[number];

export const INBOX_TAB_INVALID_MESSAGE = "Choose the action or updates tab.";

/** `messages`: only items about a message. The tab "Action needed" has none. */
export const INBOX_FILTERS = ["messages"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

export const INBOX_FILTER_INVALID_MESSAGE = "Use the messages filter or none.";

/** `GET /api/v1/inbox?tab=action|updates&filter=messages&cursor&limit`: `tab` is required. */
export const inboxListQuerySchema = z.object({
  tab: z.enum(INBOX_TABS, INBOX_TAB_INVALID_MESSAGE),
  filter: z.enum(INBOX_FILTERS, INBOX_FILTER_INVALID_MESSAGE).optional(),
});

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

/** A member shown with an item: user id and display name, never the email. */
const inboxPersonSchema = z.strictObject({ id: z.string().min(1), name: z.string() });

/** An item about a record of a project: every kind but the message kinds. */
const projectInboxItemSchema = z.strictObject({
  id: z.string().min(1),
  kind: z.enum([...INBOX_ACTION_KINDS, ...PROJECT_UPDATE_KINDS]),
  /** `true` for the "Action needed" kinds. */
  actionRequired: z.boolean(),
  /** When the caller marked the item read; read is never resolved. */
  readAt: utcInstantSchema.nullable(),
  createdAt: utcInstantSchema,
  /**
   * Who caused the event (current name); `null` only for the scheduled
   * `handover_escalated` alert, which has no acting member (`B03-L2-09`).
   */
  actor: inboxPersonSchema.nullable(),
  /** The source's project (current name). */
  project: z.strictObject({ id: z.string().min(1), name: z.string() }),
  /** The source task (current title): the task, a blocker's task or a commented task. */
  task: z.strictObject({ id: z.string().min(1), title: z.string().min(1) }).nullable(),
  /** The commented project update of a mention on an update (deep link to the project's Updates). */
  update: z
    .strictObject({ id: z.string().min(1), periodStart: calendarDateSchema, periodEnd: calendarDateSchema })
    .nullable(),
  /** The source handover of a handover kind (current title; stamped escalation time); `null` for every other kind. */
  handover: z
    .strictObject({ id: z.string().min(1), title: z.string().min(1), escalatedAt: utcInstantSchema.nullable() })
    .nullable(),
  blockerId: z.string().min(1).nullable(),
  commentId: z.string().min(1).nullable(),
  /**
   * Derived from the current source rows for an action kind (the obligation
   * no longer stands); `null` for an update kind. Independent of `readAt`.
   */
  resolved: z.boolean().nullable(),
});

/**
 * A mention in a message, or a reply in a thread the caller follows. It names
 * the message without its text; the record fields of the other items are `null`.
 */
const messageInboxItemSchema = z.strictObject({
  id: z.string().min(1),
  kind: z.enum(MESSAGE_NOTIFICATION_KINDS),
  actionRequired: z.literal(false),
  readAt: utcInstantSchema.nullable(),
  createdAt: utcInstantSchema,
  /** Who wrote the message. */
  actor: inboxPersonSchema,
  /** The room with its current name; it has no project here, also when it is a project discussion. */
  conversation: conversationRefSchema,
  /** The message to open; `rootId` is its thread, `null` for a top-level message. */
  message: z.strictObject({ id: z.string().min(1), rootId: z.string().min(1).nullable() }),
  project: z.null(),
  task: z.null(),
  update: z.null(),
  handover: z.null(),
  blockerId: z.null(),
  commentId: z.null(),
  resolved: z.null(),
});
export type MessageInboxItem = z.infer<typeof messageInboxItemSchema>;

export const inboxItemSchema = z.discriminatedUnion("kind", [projectInboxItemSchema, messageInboxItemSchema]);
export type InboxItem = z.infer<typeof inboxItemSchema>;

/** Newest first by `createdAt`, then `id`. */
export const inboxListResponseSchema = pageSchema(inboxItemSchema);
export type InboxListResponse = z.infer<typeof inboxListResponseSchema>;

/** `GET /api/v1/inbox/unread-count`: unread items the caller can see now, both tabs together and each. */
export const inboxUnreadCountResponseSchema = z.strictObject({
  ok: z.literal(true),
  unreadCount: z.number().int().min(0),
  byTab: z.strictObject({ action: z.number().int().min(0), updates: z.number().int().min(0) }),
});
export type InboxUnreadCountResponse = z.infer<typeof inboxUnreadCountResponseSchema>;

/**
 * `POST /api/v1/inbox/:notificationId/read` and `POST /api/v1/inbox/read-all`
 * take no fields: an empty body or `{}`; any field is a field error.
 */
export const inboxReadRequestSchema = z.strictObject({});

/** `POST /api/v1/inbox/:notificationId/read`: `readAt` is the first time it was marked read. */
export const inboxMarkReadResponseSchema = z.strictObject({
  ok: z.literal(true),
  id: z.string().min(1),
  readAt: utcInstantSchema,
});
export type InboxMarkReadResponse = z.infer<typeof inboxMarkReadResponseSchema>;

/** `POST /api/v1/inbox/read-all`: how many visible unread items were marked read. */
export const inboxMarkAllReadResponseSchema = z.strictObject({
  ok: z.literal(true),
  markedCount: z.number().int().min(0),
});
export type InboxMarkAllReadResponse = z.infer<typeof inboxMarkAllReadResponseSchema>;

/**
 * My Work groups in reading order (`B02-L2-19`, `docs/spec/04` UI-05), each
 * against today in WIB (DEC-013): `review` the caller's review queue
 * (`B02-L2-06`); the caller's own non-terminal tasks by due date (`overdue`
 * before today, `today`, `next_7_days` up to today + 7, `later`, `no_date`);
 * `not_ready` an assigned task still in `backlog`, whatever its due date.
 */
export const MY_WORK_GROUPS = [
  "review",
  "overdue",
  "today",
  "next_7_days",
  "later",
  "no_date",
  "not_ready",
] as const;
export type MyWorkGroup = (typeof MY_WORK_GROUPS)[number];

/** Upper bound of rows across all groups (`truncated` when more exist). */
export const MY_WORK_MAX_ROWS = 200;

export const myWorkItemSchema = taskListItemSchema.extend({ projectName: z.string() });
export type MyWorkItem = z.infer<typeof myWorkItemSchema>;

export const myWorkGroupSchema = z.strictObject({
  group: z.enum(MY_WORK_GROUPS),
  items: z.array(myWorkItemSchema),
});
export type MyWorkGroupItems = z.infer<typeof myWorkGroupSchema>;

/**
 * `GET /api/v1/me/work`: every group in `MY_WORK_GROUPS` order (empty groups
 * included), at most `MY_WORK_MAX_ROWS` rows in total. Within a group: due
 * date (undated last), priority, then `id`.
 */
export const myWorkResponseSchema = z.strictObject({
  ok: z.literal(true),
  /** The WIB calendar date the groups were computed against. */
  today: calendarDateSchema,
  groups: z.array(myWorkGroupSchema).length(MY_WORK_GROUPS.length),
  /** More rows exist than the response carries. */
  truncated: z.boolean(),
});
export type MyWorkResponse = z.infer<typeof myWorkResponseSchema>;
