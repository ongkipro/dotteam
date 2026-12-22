// Shared blocker contract (`api.blockers`, TASK-061, FR-03): the raise, edit
// and resolve requests, the blocker row allowlist with its server-computed
// `allowedActions` (TASK-079), the project list query and the follow-up date
// rule. Used by the Worker routes and the web client
// (docs/spec/02 Blocker row, docs/spec/07 §Shared service and data contract,
// DEC-013, `B02-L2-10`).
import { z } from "zod";
import { isCalendarDate, type CalendarDate } from "../time/index";
import { pageSchema } from "./common";

export const BLOCKER_STATUSES = ["open", "mitigating", "resolved"] as const;
export type BlockerStatus = (typeof BLOCKER_STATUSES)[number];

export const BLOCKER_IMPACT_MAX_LENGTH = 1000;
export const BLOCKER_NEXT_ACTION_MAX_LENGTH = 500;
export const BLOCKER_RESOLUTION_REASON_MAX_LENGTH = 1000;
/** Upper bound for blocker, task, project and user ids (the guard's identifier limit). */
export const BLOCKER_ID_MAX_LENGTH = 128;

export const FOLLOW_UP_DATE_PAST_MESSAGE = "Choose today or a later date (WIB).";
export const CRITICAL_REQUIRES_REQUIRED_MESSAGE = "A critical blocker is always required.";
export const BLOCKER_NO_CHANGE_MESSAGE = "Send at least one change.";

/** `TRANSITION_REJECTED` refinements of a blocker write (`reason` in the envelope). */
export const BLOCKER_REJECTION_REASONS = {
  /** The task is `done` or `canceled`: no new blocker. */
  taskClosed: "TASK_CLOSED",
  /** The project is `completed` or `canceled` (`B02-L2-05`). */
  projectClosed: "PROJECT_CLOSED",
  /** `resolved` is final: no edit and no second resolve. */
  blockerResolved: "BLOCKER_RESOLVED",
} as const;

const identifierSchema = z
  .string()
  .min(1, "Choose a value.")
  .max(BLOCKER_ID_MAX_LENGTH, `Use at most ${BLOCKER_ID_MAX_LENGTH} characters.`);

/** Version the client last read; a stale value is `409 VERSION_CONFLICT`. */
const expectedVersionSchema = z
  .number("Send the version you last loaded.")
  .int("Send the version you last loaded.")
  .min(1, "Send the version you last loaded.");

const impactSchema = z
  .string()
  .trim()
  .min(1, "Describe the impact.")
  .max(BLOCKER_IMPACT_MAX_LENGTH, `Use at most ${BLOCKER_IMPACT_MAX_LENGTH} characters.`);

const nextActionSchema = z
  .string()
  .trim()
  .min(1, "Enter the next action.")
  .max(BLOCKER_NEXT_ACTION_MAX_LENGTH, `Use at most ${BLOCKER_NEXT_ACTION_MAX_LENGTH} characters.`);

/** `YYYY-MM-DD` real calendar day in WIB (DEC-013); "not before today" is checked by the service. */
const followUpDateSchema = z
  .string()
  .refine(isCalendarDate, "Use a calendar date in the form YYYY-MM-DD.");

/**
 * The follow-up date rule (`B02-L2-10`, DEC-013): a WIB calendar date that is
 * today or later. `today` is the current WIB calendar date; both are
 * `YYYY-MM-DD`, so text order is date order.
 */
export function isFollowUpDateAllowed(followUpDate: CalendarDate, today: CalendarDate): boolean {
  return followUpDate >= today;
}

/**
 * `POST /api/v1/tasks/:taskId/blockers` body (`Idempotency-Key` header).
 * `ownerUserId` defaults to the raiser. A critical blocker is always required
 * (TASK-003), so `critical: true` forces `required: true`.
 */
export const raiseBlockerRequestSchema = z
  .strictObject({
    ownerUserId: identifierSchema.optional(),
    impact: impactSchema,
    nextAction: nextActionSchema,
    followUpDate: followUpDateSchema,
    required: z.boolean().default(false),
    critical: z.boolean().default(false),
  })
  .transform((value) => ({ ...value, required: value.required || value.critical }));

export type RaiseBlockerInput = z.input<typeof raiseBlockerRequestSchema>;
export type RaiseBlockerRequest = z.output<typeof raiseBlockerRequestSchema>;

const BLOCKER_EDIT_FIELDS = [
  "ownerUserId",
  "impact",
  "nextAction",
  "followUpDate",
  "required",
  "critical",
  "status",
] as const;

/**
 * `PATCH /api/v1/blockers/:blockerId` body: the fields to change and the
 * version last read. `status` only moves `open` → `mitigating`; resolving
 * uses the resolve command. Sending `ownerUserId` (re)assigns the blocker
 * and notifies that owner, so a client sends only changed fields.
 * `critical: true` forces `required: true`.
 */
export const updateBlockerRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    ownerUserId: identifierSchema.optional(),
    impact: impactSchema.optional(),
    nextAction: nextActionSchema.optional(),
    followUpDate: followUpDateSchema.optional(),
    required: z.boolean().optional(),
    critical: z.boolean().optional(),
    status: z.literal("mitigating", "Only open → mitigating is allowed here.").optional(),
  })
  .refine((value) => BLOCKER_EDIT_FIELDS.some((field) => value[field] !== undefined), {
    path: ["body"],
    message: BLOCKER_NO_CHANGE_MESSAGE,
  })
  .transform((value) => (value.critical === true ? { ...value, required: true } : value));

export type UpdateBlockerInput = z.input<typeof updateBlockerRequestSchema>;
export type UpdateBlockerRequest = z.output<typeof updateBlockerRequestSchema>;

/** `POST /api/v1/blockers/:blockerId/resolve` body; `resolved` is final. */
export const resolveBlockerRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  resolutionReason: z
    .string("Enter why the blocker is resolved.")
    .trim()
    .min(1, "Enter why the blocker is resolved.")
    .max(
      BLOCKER_RESOLUTION_REASON_MAX_LENGTH,
      `Use at most ${BLOCKER_RESOLUTION_REASON_MAX_LENGTH} characters.`,
    ),
});

export type ResolveBlockerInput = z.input<typeof resolveBlockerRequestSchema>;
export type ResolveBlockerRequest = z.output<typeof resolveBlockerRequestSchema>;

/** `GET /api/v1/projects/:projectId/blockers?status&cursor&limit` filters. */
export const blockerListQuerySchema = z.strictObject({
  status: z.enum(BLOCKER_STATUSES).optional(),
});
export type BlockerListQuery = z.infer<typeof blockerListQuerySchema>;

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

/** A person on a blocker: user id and display name, never the email. */
const personRefSchema = z.strictObject({ id: z.string().min(1), name: z.string() });

/**
 * What the caller may do on this blocker now, computed by the server from
 * `blocker-authority.ts` (`B02-L2-10`, TASK-079): the blocker's owner, its
 * raiser or a leader, on a `draft`, `active` or `on_hold` project. `edit`
 * and `resolve` need an unresolved blocker; `mitigate` (`open` →
 * `mitigating`) an `open` one. All `false` once `resolved`. The server
 * decides again on every write.
 */
export const blockerAllowedActionsSchema = z.strictObject({
  edit: z.boolean(),
  mitigate: z.boolean(),
  resolve: z.boolean(),
});
export type BlockerAllowedActions = z.infer<typeof blockerAllowedActionsSchema>;

/** Field allowlist of one blocker. */
export const blockerSchema = z.strictObject({
  id: z.string().min(1),
  task: z.strictObject({ id: z.string().min(1), title: z.string().min(1) }),
  projectId: z.string().min(1),
  status: z.enum(BLOCKER_STATUSES),
  impact: z.string().min(1),
  nextAction: z.string().min(1),
  followUpDate: followUpDateSchema,
  required: z.boolean(),
  critical: z.boolean(),
  owner: personRefSchema,
  raisedBy: personRefSchema,
  resolutionReason: z.string().min(1).nullable(),
  resolvedBy: personRefSchema.nullable(),
  resolvedAt: utcInstantSchema.nullable(),
  createdAt: utcInstantSchema,
  updatedAt: utcInstantSchema,
  version: z.number().int().min(1),
  allowedActions: blockerAllowedActionsSchema,
});
export type Blocker = z.infer<typeof blockerSchema>;

/** Ordered by follow-up date, then id (soonest action first). */
export const blockerListResponseSchema = pageSchema(blockerSchema);
export type BlockerListResponse = z.infer<typeof blockerListResponseSchema>;

/** Raise, edit and resolve (and their idempotent replays). */
export const blockerCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  blocker: blockerSchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type BlockerCommandResponse = z.infer<typeof blockerCommandResponseSchema>;

/** `?status=…&limit=…&cursor=…` for the project blocker list; empty when nothing is set. */
export function blockerListQueryString(
  query: BlockerListQuery,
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
