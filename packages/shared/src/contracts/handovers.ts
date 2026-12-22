// Shared handover contract (`api.handovers`, TASK-082, AC-04, DEC-020,
// DEC-022, `B03-L2-08`): the create, edit and transition requests, the
// handover row allowlist with its server-computed `allowedActions`, the
// detail shape (linked tasks and the `handover_event` log) and the list
// query. The sending team keeps custody through `draft`, `offered` and
// `changes_requested`; only `Acknowledge` moves it to the receiving team.
// Used by the Worker routes and the web client (docs/spec/02 Handover row,
// docs/spec/07 §Shared service and data contract).
import { z } from "zod";
import type { HandoverStatus } from "../handover/index";
import { pageSchema } from "./common";

export const HANDOVER_STATUSES = [
  "draft",
  "offered",
  "changes_requested",
  "acknowledged",
  "closed",
  "canceled",
] as const satisfies readonly HandoverStatus[];

export const HANDOVER_EVENT_KINDS = [
  "created",
  "updated",
  "offered",
  "changes_requested",
  "acknowledged",
  "closed",
  "canceled",
  "escalated",
] as const;
export type HandoverEventKind = (typeof HANDOVER_EVENT_KINDS)[number];

/** The `handover` CHECK lengths (`length()` characters; Zod counts UTF-16 units, never more). */
export const HANDOVER_TITLE_MAX_LENGTH = 200;
export const HANDOVER_TEXT_MAX_LENGTH = 4000;
/** The `handover_event.reason` CHECK length. */
export const HANDOVER_REASON_MAX_LENGTH = 1000;
/**
 * Upper bound of linked tasks: an edit that swaps every task writes
 * `2 × 20` link statements plus one event, inside the guard's 50-statement
 * budget.
 */
export const HANDOVER_TASKS_MAX = 20;
/** Upper bound of handover, project, team, task and user ids (the guard's identifier limit). */
export const HANDOVER_ID_MAX_LENGTH = 128;

export const HANDOVER_SAME_TEAM_MESSAGE = "Choose a receiving team other than the sending team.";
export const HANDOVER_TEAM_NOT_PARTICIPATING_MESSAGE = "Choose a team that participates in this project.";
export const HANDOVER_TASK_NOT_IN_PROJECT_MESSAGE = "Link only tasks of this project.";
export const HANDOVER_NO_CHANGE_MESSAGE = "Send at least one change.";

/** `TRANSITION_REJECTED` refinements of a handover write (`reason` in the envelope). */
export const HANDOVER_REJECTION_REASONS = {
  /** The action cannot start from the handover's current status. */
  invalidStatus: "HANDOVER_STATUS",
  /** The project is `completed` or `canceled`: no new or edited handover and no offer. */
  projectClosed: "PROJECT_CLOSED",
  /** The sending or receiving team no longer participates in the project. */
  teamNotParticipating: "TEAM_NOT_PARTICIPATING",
} as const;

const identifierSchema = z
  .string()
  .min(1, "Choose a value.")
  .max(HANDOVER_ID_MAX_LENGTH, `Use at most ${HANDOVER_ID_MAX_LENGTH} characters.`);

/** Version the client last read; a stale value is `409 VERSION_CONFLICT`. */
const expectedVersionSchema = z
  .number("Send the version you last loaded.")
  .int("Send the version you last loaded.")
  .min(1, "Send the version you last loaded.");

const titleSchema = z
  .string("Enter a title.")
  .trim()
  .min(1, "Enter a title.")
  .max(HANDOVER_TITLE_MAX_LENGTH, `Use at most ${HANDOVER_TITLE_MAX_LENGTH} characters.`);

/** Deliverables, acceptance criteria and pending items: trimmed plain text, may be empty. */
const handoverTextSchema = z
  .string()
  .trim()
  .max(HANDOVER_TEXT_MAX_LENGTH, `Use at most ${HANDOVER_TEXT_MAX_LENGTH} characters.`);

const reasonSchema = z
  .string("Enter a reason.")
  .trim()
  .min(1, "Enter a reason.")
  .max(HANDOVER_REASON_MAX_LENGTH, `Use at most ${HANDOVER_REASON_MAX_LENGTH} characters.`);

function hasDistinctItems(items: readonly string[]): boolean {
  return new Set(items).size === items.length;
}

const taskIdsSchema = z
  .array(identifierSchema)
  .max(HANDOVER_TASKS_MAX, `Link at most ${HANDOVER_TASKS_MAX} tasks.`)
  .refine(hasDistinctItems, "Link each task only once.");

/**
 * `POST /api/v1/projects/:projectId/handovers` body (`Idempotency-Key`
 * header): a new `draft` in the sending team's custody. Both teams must
 * participate in the project and every linked task must belong to it.
 */
export const createHandoverRequestSchema = z
  .strictObject({
    title: titleSchema,
    sendingTeamId: identifierSchema,
    receivingTeamId: identifierSchema,
    deliverables: handoverTextSchema.default(""),
    acceptanceCriteria: handoverTextSchema.default(""),
    pendingItems: handoverTextSchema.default(""),
    taskIds: taskIdsSchema.default([]),
  })
  .refine((value) => value.sendingTeamId !== value.receivingTeamId, {
    path: ["receivingTeamId"],
    message: HANDOVER_SAME_TEAM_MESSAGE,
  });
export type CreateHandoverInput = z.input<typeof createHandoverRequestSchema>;
export type CreateHandoverRequest = z.output<typeof createHandoverRequestSchema>;

const HANDOVER_EDIT_FIELDS = ["title", "deliverables", "acceptanceCriteria", "pendingItems", "taskIds"] as const;

/**
 * `PATCH /api/v1/handovers/:handoverId` body: the changed fields and the
 * version last read. `taskIds` replaces the whole linked-task set. Allowed
 * while the sending team holds an unoffered draft (`draft`,
 * `changes_requested`); the teams never change.
 */
export const updateHandoverRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    title: titleSchema.optional(),
    deliverables: handoverTextSchema.optional(),
    acceptanceCriteria: handoverTextSchema.optional(),
    pendingItems: handoverTextSchema.optional(),
    taskIds: taskIdsSchema.optional(),
  })
  .refine((value) => HANDOVER_EDIT_FIELDS.some((field) => value[field] !== undefined), {
    path: ["body"],
    message: HANDOVER_NO_CHANGE_MESSAGE,
  });
export type UpdateHandoverInput = z.input<typeof updateHandoverRequestSchema>;
export type UpdateHandoverRequest = z.output<typeof updateHandoverRequestSchema>;

/** `POST …/offer`, `…/acknowledge` and `…/close` body. */
export const handoverTransitionRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type HandoverTransitionInput = z.input<typeof handoverTransitionRequestSchema>;
export type HandoverTransitionRequest = z.output<typeof handoverTransitionRequestSchema>;

/** `POST …/request-changes` body: the reason is required (the sender keeps custody). */
export const requestHandoverChangesRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  reason: reasonSchema,
});
export type RequestHandoverChangesInput = z.input<typeof requestHandoverChangesRequestSchema>;
export type RequestHandoverChangesRequest = z.output<typeof requestHandoverChangesRequestSchema>;

/** `POST …/cancel` body: an optional reason kept on the event. */
export const cancelHandoverRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  reason: reasonSchema.optional(),
});
export type CancelHandoverInput = z.input<typeof cancelHandoverRequestSchema>;
export type CancelHandoverRequest = z.output<typeof cancelHandoverRequestSchema>;

/** `GET /api/v1/projects/:projectId/handovers?status&cursor&limit` filters. */
export const handoverListQuerySchema = z.strictObject({
  status: z.enum(HANDOVER_STATUSES).optional(),
});
export type HandoverListQuery = z.infer<typeof handoverListQuerySchema>;

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

/** A person on a handover: user id and display name, never the email. */
const personRefSchema = z.strictObject({ id: z.string().min(1), name: z.string() });
const teamRefSchema = z.strictObject({ id: z.string().min(1), name: z.string() });

/**
 * What the caller may do on this handover now, computed by the server
 * (`B03-L2-08`; a leader is a `Director`/`CTO` of that team, or the
 * `owner`): `edit` by the creator or a sending leader while `draft` or
 * `changes_requested` on an open project; `offer` by a sending leader from
 * `draft` or `changes_requested` on an open project; `requestChanges` and
 * `acknowledge` by a receiving leader while `offered`; `close` by a
 * receiving leader once `acknowledged`; `cancel` before `acknowledged` by a
 * sending leader, or by the creator while `draft`. The server decides again
 * on every write.
 */
export const handoverAllowedActionsSchema = z.strictObject({
  edit: z.boolean(),
  offer: z.boolean(),
  requestChanges: z.boolean(),
  acknowledge: z.boolean(),
  close: z.boolean(),
  cancel: z.boolean(),
});
export type HandoverAllowedActions = z.infer<typeof handoverAllowedActionsSchema>;

const handoverShape = {
  id: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string().min(1),
  status: z.enum(HANDOVER_STATUSES),
  sendingTeam: teamRefSchema,
  receivingTeam: teamRefSchema,
  /** The sending team until `Acknowledge`, then the receiving team (DEC-022). */
  custodyTeam: teamRefSchema,
  deliverables: z.string(),
  acceptanceCriteria: z.string(),
  pendingItems: z.string(),
  createdBy: personRefSchema,
  /** The latest offer; the 24 working-hour escalation clock starts here (`B03-L2-09`). */
  offeredAt: utcInstantSchema.nullable(),
  acknowledgedAt: utcInstantSchema.nullable(),
  /** Stamped once by the scheduled escalation (TASK-080). */
  escalatedAt: utcInstantSchema.nullable(),
  /** Number of linked tasks. */
  taskCount: z.number().int().min(0),
  createdAt: utcInstantSchema,
  updatedAt: utcInstantSchema,
  version: z.number().int().min(1),
  allowedActions: handoverAllowedActionsSchema,
};

/** Field allowlist of one handover in a list. */
export const handoverSchema = z.strictObject(handoverShape);
export type Handover = z.infer<typeof handoverSchema>;

/** A linked task: id, title and current status. */
export const handoverTaskSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  status: z.string().min(1),
});
export type HandoverTask = z.infer<typeof handoverTaskSchema>;

/** One `handover_event` log entry; only the scheduled escalation has no actor. */
export const handoverEventSchema = z.strictObject({
  id: z.string().min(1),
  kind: z.enum(HANDOVER_EVENT_KINDS),
  actor: personRefSchema.nullable(),
  reason: z.string().min(1).nullable(),
  createdAt: utcInstantSchema,
});
export type HandoverEvent = z.infer<typeof handoverEventSchema>;

/** A handover with its linked tasks (by title, then id) and its event log (oldest first). */
export const handoverDetailSchema = z.strictObject({
  ...handoverShape,
  tasks: z.array(handoverTaskSchema),
  events: z.array(handoverEventSchema),
});
export type HandoverDetail = z.infer<typeof handoverDetailSchema>;

/** Newest first (`createdAt` desc, then id desc). */
export const handoverListResponseSchema = pageSchema(handoverSchema);
export type HandoverListResponse = z.infer<typeof handoverListResponseSchema>;

/** `GET /api/v1/handovers/:handoverId`. */
export const handoverDetailResponseSchema = z.strictObject({ ok: z.literal(true), handover: handoverDetailSchema });
export type HandoverDetailResponse = z.infer<typeof handoverDetailResponseSchema>;

/** Create, edit and every transition (and their idempotent replays). */
export const handoverCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  handover: handoverDetailSchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type HandoverCommandResponse = z.infer<typeof handoverCommandResponseSchema>;

/** `?status=…&limit=…&cursor=…` for the project handover list; empty when nothing is set. */
export function handoverListQueryString(
  query: HandoverListQuery,
  page: { cursor?: string | null; limit?: number } = {},
): string {
  const params: [name: string, value: string][] = [];
  if (query.status) {
    params.push(["status", query.status]);
  }
  if (page.limit !== undefined) {
    params.push(["limit", String(page.limit)]);
  }
  if (page.cursor) {
    params.push(["cursor", page.cursor]);
  }
  // The shared package has no DOM types, so no URLSearchParams.
  const text = params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&");
  return text === "" ? "" : `?${text}`;
}
