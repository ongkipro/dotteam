// Shared Activity contract (`shared.integrations`, TASK-122; AC-INT-12,
// DEC-027, `B05-L2-01`, `B05-L2-03`): the query, row and page of the audit log
// at `GET /api/v1/activity`. The server lists only events of records the
// reader can see and only fields it allows for that action; the raw audit
// payload never leaves it. Used by the Worker route and the web client.
import { z } from "zod";
import { isCalendarDate } from "../time/index";
import { pageSchema } from "./common";
import { calendarDateSchema } from "./projects";

/** Transports an audit event can carry (the `audit_event.transport` CHECK). */
export const ACTIVITY_TRANSPORTS = ["web", "cli", "mcp", "github"] as const;
export type ActivityTransport = (typeof ACTIVITY_TRANSPORTS)[number];

/** Records of one project: `director` and `cto` see events of projects they can see. */
export const ACTIVITY_PROJECT_RESOURCE_TYPES = [
  "project",
  "milestone",
  "project_period_kpi",
  "task",
  "task_checklist_item",
  "task_evidence",
  "blocker",
  "comment",
  "comment_assignment",
  "project_update",
  "handover",
  "client_journey",
  "share_link",
  "github_repo_mapping",
  // Of a project, a team or the organization, and a request of a project or of
  // none (DEC-041): an event without a project is the `owner`'s.
  "document",
  "workflow_run",
  "workflow_run_step",
  "workflow_step_evidence",
  "intake_item",
  "scope_change",
] as const;
/**
 * Records whose events only the `owner` sees: those without a project of their
 * own, and rooms and messages, also of a project discussion (DEC-037).
 */
export const ACTIVITY_OWNER_RESOURCE_TYPES = [
  "member",
  "team",
  "invitation",
  "user",
  "personal_access_token",
  "daily_checkin",
  "file_object",
  "conversation",
  "message",
  "workspace_module",
  "workflow",
  "client",
  "client_contact",
  "export",
] as const;
/**
 * Every `audit_event.resource_type` the log lists; a new guarded root table
 * must be added to one of the lists above. The one exception is `saved_view`:
 * a view is personal, so its audit rows are kept and never listed (DEC-041).
 */
export const ACTIVITY_RESOURCE_TYPES = [...ACTIVITY_PROJECT_RESOURCE_TYPES, ...ACTIVITY_OWNER_RESOURCE_TYPES] as const;
export type ActivityResourceType = (typeof ACTIVITY_RESOURCE_TYPES)[number];

/** Audit action, for example `task.created`. */
export const auditActionSchema = z.string().regex(/^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/);

/** One field a write sets and its new value; a list holds text values, for example scopes or team ids. */
export const recordChangeSchema = z.strictObject({
  field: z.string().min(1).max(64),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]),
});
export type RecordChange = z.infer<typeof recordChangeSchema>;

/** Longest text value of an activity row, so no comment, note or file body fits. */
export const ACTIVITY_VALUE_MAX_LENGTH = 500;
/** Field names no activity row may carry, a second check behind the server's per-action allowlist. */
const ACTIVITY_REDACTED_FIELD_PATTERN = /token|secret|hash|digest|password|signature|cookie|session/i;

const activityTextSchema = z.string().max(ACTIVITY_VALUE_MAX_LENGTH);
export const activityChangeSchema = z.strictObject({
  field: recordChangeSchema.shape.field.refine(
    (field) => !ACTIVITY_REDACTED_FIELD_PATTERN.test(field),
    "This field is never part of the activity log.",
  ),
  value: z.union([activityTextSchema, z.number(), z.boolean(), z.array(activityTextSchema), z.null()]),
});

/**
 * `GET /api/v1/activity?transport&resourceType&from&to&cursor&limit`: `from`
 * and `to` are inclusive WIB dates and each may be left out. Events of type
 * `message` are listed only with `resourceType=message` (DEC-037).
 */
export const activityListQuerySchema = z
  .strictObject({
    transport: z.enum(ACTIVITY_TRANSPORTS, "Choose a transport.").optional(),
    resourceType: z.enum(ACTIVITY_RESOURCE_TYPES, "Choose a resource type.").optional(),
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
  })
  .refine(
    // A malformed date already failed its own field; only judge real dates.
    ({ from = "", to = "" }) => !isCalendarDate(from) || !isCalendarDate(to) || from <= to,
    { message: "Choose an end date on or after the start date.", path: ["to"] },
  );
export type ActivityListQuery = z.infer<typeof activityListQuerySchema>;

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
/** A record or person: id and current display name, never an email. */
const refSchema = z.strictObject({ id: z.string().min(1), name: z.string() });

/** One audit event as the reader may see it. */
export const activityItemSchema = z.strictObject({
  id: z.string().min(1),
  occurredAt: utcInstantSchema,
  /** The member the event is recorded for; for `github` events the member who mapped the repository. */
  actor: refSchema,
  transport: z.enum(ACTIVITY_TRANSPORTS),
  action: auditActionSchema,
  resource: z.strictObject({
    type: z.enum(ACTIVITY_RESOURCE_TYPES),
    id: z.string().min(1),
    /** Current title or name for display; `null` when the record has none or no longer exists. */
    label: z.string().min(1).nullable(),
    /** The record's version after the event. */
    version: z.number().int().min(1),
  }),
  /** Project of a project record, for the link and its name. */
  project: refSchema.nullable(),
  /** Task of a task record or of a record on a task, for the link and its title. */
  task: z.strictObject({ id: z.string().min(1), title: z.string().min(1) }).nullable(),
  mutationId: z.string().min(1),
  /** New values of the fields allowed for this action; empty for an action without allowed fields. */
  changes: z.array(activityChangeSchema),
});
export type ActivityItem = z.infer<typeof activityItemSchema>;

/** `GET /api/v1/activity`: newest first by `occurredAt`, then `id`. */
export const activityListResponseSchema = pageSchema(activityItemSchema);
export type ActivityListResponse = z.infer<typeof activityListResponseSchema>;
