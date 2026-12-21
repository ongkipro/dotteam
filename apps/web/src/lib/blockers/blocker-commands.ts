import { epochMsToInstant, toWibCalendarDate, type CalendarDate } from "@dotteam/shared";
import {
  BLOCKER_ID_MAX_LENGTH,
  BLOCKER_REJECTION_REASONS,
  CRITICAL_REQUIRES_REQUIRED_MESSAGE,
  FOLLOW_UP_DATE_PAST_MESSAGE,
  isFollowUpDateAllowed,
  raiseBlockerRequestSchema,
  resolveBlockerRequestSchema,
  updateBlockerRequestSchema,
  type Blocker,
  type RaiseBlockerRequest,
  type ResolveBlockerRequest,
  type UpdateBlockerRequest,
} from "@dotteam/shared/contracts/blockers";
import type { FieldErrors } from "@dotteam/shared/contracts/common";
import type { z } from "zod";
import { createDb, type DotteamDb } from "../../db/client";
import type { GuardedFieldError, GuardedMutationChanges } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import {
  prepareGuardedCreate,
  prepareGuardedMutation,
  runGuardedCreate,
  runGuardedMutation,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../guarded-mutation";
import { notificationChildren } from "../execution/notifications";
import { taskActivityChild } from "../execution/task-activity";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { loadVisibleTask } from "../permissions/task-visibility";
import {
  BODY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_MISSING_MESSAGE,
  UNKNOWN_FIELD_MESSAGE,
} from "../projects/project-create";
import { canChangeBlocker, canRaiseBlocker } from "./blocker-authority";
import { findBlocker, loadVisibleBlocker, type VisibleBlocker } from "./blocker-read";

// Blocker commands (TASK-061, `domain.blockers`, FR-03, `B02-L2-10`): raise on
// a task, edit or mitigate (`open` → `mitigating`), and resolve (final). Order
// of checks: an inactive actor (403), a task or blocker the actor cannot see,
// hidden or absent alike (404), authority (403), the Idempotency-Key and body
// (422); for an update, an `expectedVersion` ahead of the fresh read (409) and,
// at the version read, `resolved` is final (422 `TRANSITION_REJECTED`); then
// the WIB follow-up date (422, DEC-013) unless a committed receipt with the
// same key and payload replays.
// One TASK-057 guarded write then adds the `task_activity` child, a
// `blocker_assigned` notification to an owner who is not the actor, audit,
// receipt and outbox, and decides in SQL: the actor still sees the project
// (`actor_sees_project`, else 404), the project accepts task writes
// (`B02-L2-05`), a new blocker's task is not `done`/`canceled`, and the owner
// written is an active member who sees the project (`eligible_task_member`).
// An update is pinned to `expectedVersion` (409 when stale), and every
// blocker write bumps the version, so the state checked at that version is
// the state written over: a resolved blocker is never written again.

export const BLOCKER_OPERATIONS = {
  raised: "blocker.raised",
  updated: "blocker.updated",
  resolved: "blocker.resolved",
} as const;

/** Task statuses that accept a new blocker; `done` and `canceled` do not. */
export const BLOCKER_OPEN_TASK_STATUSES = ["backlog", "ready", "in_progress", "in_review"] as const;

export const BLOCKER_OWNER_NOT_ELIGIBLE_MESSAGE =
  "Choose an active member who can see this project as the owner.";

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

interface BlockerCommandBase {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
  /** Server clock (epoch ms) for the WIB "today" and `resolved_at`; defaults to `Date.now()`. */
  now?: number;
}

export interface RaiseBlockerCommand extends BlockerCommandBase {
  taskId: string;
}

export interface ChangeBlockerCommand extends BlockerCommandBase {
  blockerId: string;
}

export type BlockerRejectionReason = (typeof BLOCKER_REJECTION_REASONS)[keyof typeof BLOCKER_REJECTION_REASONS];

export type BlockerCommandOutcome =
  | {
      ok: true;
      /** `true` when a committed command with the same key and payload was returned. */
      replayed: boolean;
      blocker: Blocker;
      version: number;
      mutationId: string;
    }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: BlockerRejectionReason }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

/** The current WIB calendar date (DEC-013) for the server clock `now`. */
export function wibToday(now: number): CalendarDate {
  return toWibCalendarDate(epochMsToInstant(now));
}

interface GuardedCommandIdentity {
  actorId: string;
  transport: MutationTransport;
  idempotencyKey: string;
}

/**
 * The guarded create of a new blocker. The owner notification and the
 * `eligible_task_member` condition name exactly the `owner_user_id` written.
 */
export function buildRaiseBlockerCommand(
  input: GuardedCommandIdentity & { taskId: string; ownerUserId: string; request: RaiseBlockerRequest },
): GuardedCreateCommand<"blocker"> {
  const { request } = input;
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: BLOCKER_OPERATIONS.raised,
    resourceTable: "blocker",
    values: {
      task_id: input.taskId,
      owner_user_id: input.ownerUserId,
      impact: request.impact,
      next_action: request.nextAction,
      follow_up_date: request.followUpDate,
      required: request.required || request.critical ? 1 : 0,
      critical: request.critical ? 1 : 0,
    },
    children: [
      taskActivityChild({ kind: "blocker_raised" }),
      ...notificationChildren("blocker", {
        actorId: input.actorId,
        kind: "blocker_assigned",
        recipientUserIds: [input.ownerUserId],
      }),
    ],
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "project_accepts_task_writes" },
      { kind: "task_in_statuses", statuses: BLOCKER_OPEN_TASK_STATUSES },
      { kind: "eligible_task_member", userId: input.ownerUserId },
    ],
  };
}

/**
 * The guarded update of an edit or mitigation, built from the request alone
 * so a retry digests the same payload. Sending `ownerUserId` reassigns: the
 * condition and the notification name exactly that owner.
 */
export function buildUpdateBlockerCommand(
  input: GuardedCommandIdentity & { blockerId: string; request: UpdateBlockerRequest },
): GuardedMutationCommand<"blocker"> {
  const { request } = input;
  const changes: GuardedMutationChanges<"blocker"> = {};
  if (request.ownerUserId !== undefined) changes.owner_user_id = request.ownerUserId;
  if (request.impact !== undefined) changes.impact = request.impact;
  if (request.nextAction !== undefined) changes.next_action = request.nextAction;
  if (request.followUpDate !== undefined) changes.follow_up_date = request.followUpDate;
  if (request.critical === true) {
    changes.required = 1;
  } else if (request.required !== undefined) {
    changes.required = request.required ? 1 : 0;
  }
  if (request.critical !== undefined) changes.critical = request.critical ? 1 : 0;
  if (request.status !== undefined) changes.status = request.status;

  const rootConditions: GuardedRootCondition[] = [
    { kind: "actor_sees_project" },
    { kind: "project_accepts_task_writes" },
  ];
  if (request.ownerUserId !== undefined) {
    rootConditions.push({ kind: "eligible_task_member", userId: request.ownerUserId });
  }
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: BLOCKER_OPERATIONS.updated,
    resourceTable: "blocker",
    resourceId: input.blockerId,
    expectedVersion: request.expectedVersion,
    changes,
    children: [
      taskActivityChild({ kind: "blocker_updated" }),
      ...(request.ownerUserId === undefined
        ? []
        : notificationChildren("blocker", {
            actorId: input.actorId,
            kind: "blocker_assigned",
            recipientUserIds: [request.ownerUserId],
          })),
    ],
    rootConditions,
  };
}

/** The guarded update that resolves a blocker; the activity entry keeps the reason. */
export function buildResolveBlockerCommand(
  input: GuardedCommandIdentity & { blockerId: string; request: ResolveBlockerRequest; resolvedAt: string },
): GuardedMutationCommand<"blocker"> {
  const { request } = input;
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: BLOCKER_OPERATIONS.resolved,
    resourceTable: "blocker",
    resourceId: input.blockerId,
    expectedVersion: request.expectedVersion,
    changes: {
      status: "resolved",
      resolution_reason: request.resolutionReason,
      resolved_by_user_id: input.actorId,
      resolved_at: input.resolvedAt,
    },
    children: [taskActivityChild({ kind: "blocker_resolved", reason: request.resolutionReason })],
    rootConditions: [{ kind: "actor_sees_project" }, { kind: "project_accepts_task_writes" }],
  };
}

function invalid(fieldErrors: FieldErrors): BlockerCommandOutcome {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors };
}

function rejected(reason: BlockerRejectionReason): BlockerCommandOutcome {
  return { ok: false, code: "TRANSITION_REJECTED", reason };
}

/**
 * An empty field-error map without a prototype, so a request field named
 * `constructor`, `__proto__` or `toString` is an ordinary key (a 422), never
 * an inherited member that breaks `addFieldError`.
 */
function emptyFieldErrors(): FieldErrors {
  return Object.create(null) as FieldErrors;
}

function addFieldError(fieldErrors: FieldErrors, field: string, message: string): void {
  const messages = Object.hasOwn(fieldErrors, field) ? (fieldErrors[field] ?? []) : [];
  if (!messages.includes(message)) {
    messages.push(message);
  }
  fieldErrors[field] = messages;
}

/** Zod issues keyed by top-level request field; an unknown key names itself. */
function requestFieldErrors(error: z.ZodError): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        addFieldError(fieldErrors, key, UNKNOWN_FIELD_MESSAGE);
      }
      continue;
    }
    const [head] = issue.path;
    addFieldError(fieldErrors, head === undefined ? "body" : String(head), issue.message);
  }
  return fieldErrors;
}

/** Request field of each guarded `blocker` column. */
const GUARD_COLUMN_FIELDS: Readonly<Record<string, string>> = {
  owner_user_id: "ownerUserId",
  impact: "impact",
  next_action: "nextAction",
  follow_up_date: "followUpDate",
  required: "required",
  critical: "critical",
  status: "status",
  resolution_reason: "resolutionReason",
};

/** Maps guard field errors (a stored-data rule after request validation) to request fields. */
function guardFieldErrors(errors: readonly GuardedFieldError[]): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const { field, message } of errors) {
    const [head, column] = field.split(".");
    const requestField =
      (head === "values" || head === "changes") && column !== undefined
        ? (GUARD_COLUMN_FIELDS[column] ?? "body")
        : "body";
    addFieldError(fieldErrors, requestField, message);
  }
  return fieldErrors;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** A path id the guard could store (1-128 characters); anything else names no row. */
function isPathId(value: string): boolean {
  return value.length > 0 && value.length <= BLOCKER_ID_MAX_LENGTH;
}

type ParsedRequest<Request> =
  | { ok: true; idempotencyKey: string; request: Request }
  | { ok: false; outcome: BlockerCommandOutcome };

/** The Idempotency-Key, then the JSON body against `schema` (both 422). */
function parseRequest<Request>(
  command: BlockerCommandBase,
  schema: z.ZodType<Request, unknown>,
): ParsedRequest<Request> {
  const { idempotencyKey } = command;
  if (idempotencyKey === undefined || idempotencyKey === "") {
    return { ok: false, outcome: invalid({ idempotencyKey: [IDEMPOTENCY_KEY_MISSING_MESSAGE] }) };
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return { ok: false, outcome: invalid({ idempotencyKey: [IDEMPOTENCY_KEY_INVALID_MESSAGE] }) };
  }
  const body = parseJson(command.bodyText);
  if (!body.ok) {
    return { ok: false, outcome: invalid({ body: [BODY_INVALID_MESSAGE] }) };
  }
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) {
    return { ok: false, outcome: invalid(requestFieldErrors(parsed.error)) };
  }
  return { ok: true, idempotencyKey, request: parsed.data };
}

/**
 * Maps the guarded write's result; a success re-reads the blocker under the
 * caller's visibility. An update the stored rules refused (a status or field
 * change the `blocker_resolution_check` CHECK rejects because the row became
 * `resolved` without a version change) answers `BLOCKER_RESOLVED` when the
 * blocker now reads `resolved`, never a generic stored-data error.
 */
async function settle(
  db: DotteamDb,
  scope: ActorScope,
  result: GuardedMutationResult,
  updatedBlockerId?: string,
): Promise<BlockerCommandOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED": {
        if (updatedBlockerId !== undefined && result.fieldErrors.some(({ field }) => field === "row")) {
          const current = await loadVisibleBlocker(db, scope, updatedBlockerId);
          if (current?.status === "resolved") {
            return rejected(BLOCKER_REJECTION_REASONS.blockerResolved);
          }
        }
        return invalid(guardFieldErrors(result.fieldErrors));
      }
      case "FORBIDDEN":
      case "NOT_FOUND":
        return { ok: false, code: result.code };
      case "VERSION_CONFLICT":
        return { ok: false, code: "VERSION_CONFLICT" };
      case "IDEMPOTENCY_CONFLICT":
        return {
          ok: false,
          code: "IDEMPOTENCY_CONFLICT",
          reason: result.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
        };
      case "PRECONDITION_FAILED":
        switch (result.condition) {
          // Losing sight of the project between the read and the write: hidden = absent (AC-14).
          case "actor_sees_project":
            return { ok: false, code: "NOT_FOUND" };
          case "project_accepts_task_writes":
            return rejected(BLOCKER_REJECTION_REASONS.projectClosed);
          case "task_in_statuses":
            return rejected(BLOCKER_REJECTION_REASONS.taskClosed);
          case "eligible_task_member":
            return invalid({ ownerUserId: [BLOCKER_OWNER_NOT_ELIGIBLE_MESSAGE] });
          default:
            throw new Error(`blocker command got unexpected root condition ${result.condition}`);
        }
    }
  }
  // The blocker as it is now (also on replay); blockers are never deleted.
  const current = await findBlocker(db, scope, result.result.resourceId);
  if (current === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  return {
    ok: true,
    replayed: result.replayed,
    blocker: current,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

/**
 * A request whose follow-up date is before today in WIB: the replay of a
 * committed command with the same key and payload (a retry after WIB
 * midnight of a write that chose "today"), else 422. Only reads the receipt
 * through the guard's pre-check; never writes.
 */
async function replayOrPastFollowUpDate(
  db: DotteamDb,
  scope: ActorScope,
  prepared: PreparedGuardedMutation,
): Promise<BlockerCommandOutcome> {
  if (prepared.status === "resolved" && prepared.result.ok && prepared.result.replayed) {
    return settle(db, scope, prepared.result);
  }
  return invalid({ followUpDate: [FOLLOW_UP_DATE_PAST_MESSAGE] });
}

/**
 * A blocker command after its checks: already decided (`resolved`), or ready
 * to run its single guarded write (`ready`). Exposed like the guard's
 * `prepare*` functions, so tests can land a concurrent write between the
 * checks and the write; the guarded write alone decides that race.
 */
export type PreparedBlockerCommand =
  | { status: "resolved"; outcome: BlockerCommandOutcome }
  | { status: "ready"; commit: () => Promise<BlockerCommandOutcome> };

function decided(outcome: BlockerCommandOutcome): PreparedBlockerCommand {
  return { status: "resolved", outcome };
}

function settlePrepared(prepared: PreparedBlockerCommand): Promise<BlockerCommandOutcome> | BlockerCommandOutcome {
  return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
}

/** `POST /api/v1/tasks/:taskId/blockers`: a new `open` blocker at version 1. */
export async function raiseBlocker(d1: D1Database, command: RaiseBlockerCommand): Promise<BlockerCommandOutcome> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return { ok: false, code: "FORBIDDEN" };
  }
  const visibleTask = isPathId(command.taskId) ? await loadVisibleTask(db, scope, command.taskId) : null;
  if (visibleTask === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  if (!canRaiseBlocker(scope, visibleTask)) {
    return { ok: false, code: "FORBIDDEN" };
  }
  const parsed = parseRequest(command, raiseBlockerRequestSchema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  const { idempotencyKey, request } = parsed;
  const guardedCommand = buildRaiseBlockerCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    taskId: visibleTask.id,
    ownerUserId: request.ownerUserId ?? scope.userId,
    request,
  });
  if (!isFollowUpDateAllowed(request.followUpDate, wibToday(command.now ?? Date.now()))) {
    return replayOrPastFollowUpDate(db, scope, await prepareGuardedCreate(d1, guardedCommand));
  }
  return settle(db, scope, await runGuardedCreate(d1, guardedCommand));
}

type LoadedBlocker =
  | { ok: true; db: DotteamDb; scope: ActorScope; visibleBlocker: VisibleBlocker }
  | { ok: false; outcome: BlockerCommandOutcome };

/** Scope (403), the visible blocker (404) and the owner-raiser-leader authority (403). */
async function loadChangeableBlocker(d1: D1Database, command: ChangeBlockerCommand): Promise<LoadedBlocker> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return { ok: false, outcome: { ok: false, code: "FORBIDDEN" } };
  }
  const visibleBlocker = isPathId(command.blockerId)
    ? await loadVisibleBlocker(db, scope, command.blockerId)
    : null;
  if (visibleBlocker === null) {
    return { ok: false, outcome: { ok: false, code: "NOT_FOUND" } };
  }
  if (!canChangeBlocker(scope, visibleBlocker)) {
    return { ok: false, outcome: { ok: false, code: "FORBIDDEN" } };
  }
  return { ok: true, db, scope, visibleBlocker };
}

/**
 * State checks of an update against the blocker read on this request. The
 * fresh read is never older than a version the client legitimately read, so
 * an `expectedVersion` ahead of it is a conflict before any write: otherwise a
 * concurrent write reaching that version (a resolve) would be written over
 * without these checks. At the version read, `resolved` is final. An older
 * version goes to the guard, which replays its receipt or answers 409.
 */
function blockerStateRefusal(
  visibleBlocker: VisibleBlocker,
  expectedVersion: number,
): BlockerCommandOutcome | null {
  if (expectedVersion > visibleBlocker.version) {
    return { ok: false, code: "VERSION_CONFLICT" };
  }
  if (expectedVersion === visibleBlocker.version && visibleBlocker.status === "resolved") {
    return rejected(BLOCKER_REJECTION_REASONS.blockerResolved);
  }
  return null;
}

/**
 * Checks of `PATCH /api/v1/blockers/:blockerId`: edits owner, impact, next
 * action, follow-up date, required or critical, or moves `open` →
 * `mitigating`.
 */
export async function prepareUpdateBlocker(
  d1: D1Database,
  command: ChangeBlockerCommand,
): Promise<PreparedBlockerCommand> {
  const loaded = await loadChangeableBlocker(d1, command);
  if (!loaded.ok) {
    return decided(loaded.outcome);
  }
  const { db, scope, visibleBlocker } = loaded;
  const parsed = parseRequest(command, updateBlockerRequestSchema);
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  const stateRefusal = blockerStateRefusal(visibleBlocker, request.expectedVersion);
  if (stateRefusal !== null) {
    return decided(stateRefusal);
  }
  if (visibleBlocker.version === request.expectedVersion) {
    const critical = request.critical ?? visibleBlocker.critical;
    if (critical && request.required === false) {
      return decided(invalid({ required: [CRITICAL_REQUIRES_REQUIRED_MESSAGE] }));
    }
  }
  const guardedCommand = buildUpdateBlockerCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    blockerId: visibleBlocker.id,
    request,
  });
  if (
    request.followUpDate !== undefined &&
    !isFollowUpDateAllowed(request.followUpDate, wibToday(command.now ?? Date.now()))
  ) {
    return decided(await replayOrPastFollowUpDate(db, scope, await prepareGuardedMutation(d1, guardedCommand)));
  }
  return {
    status: "ready",
    commit: async () => settle(db, scope, await runGuardedMutation(d1, guardedCommand), visibleBlocker.id),
  };
}

/** `PATCH /api/v1/blockers/:blockerId`. */
export async function updateBlocker(d1: D1Database, command: ChangeBlockerCommand): Promise<BlockerCommandOutcome> {
  return settlePrepared(await prepareUpdateBlocker(d1, command));
}

/** Checks of `POST /api/v1/blockers/:blockerId/resolve`: `resolved` with a reason; final. */
export async function prepareResolveBlocker(
  d1: D1Database,
  command: ChangeBlockerCommand,
): Promise<PreparedBlockerCommand> {
  const loaded = await loadChangeableBlocker(d1, command);
  if (!loaded.ok) {
    return decided(loaded.outcome);
  }
  const { db, scope, visibleBlocker } = loaded;
  const parsed = parseRequest(command, resolveBlockerRequestSchema);
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  const stateRefusal = blockerStateRefusal(visibleBlocker, request.expectedVersion);
  if (stateRefusal !== null) {
    return decided(stateRefusal);
  }
  // `resolved_at` is part of the payload digest. A resolved blocker keeps its
  // `resolved_at` forever, so a retry of the committed resolve sends the
  // stored instant and replays its receipt instead of a payload mismatch;
  // any other command against a resolved blocker is at a stale version (409).
  const resolvedAt =
    visibleBlocker.status === "resolved" && visibleBlocker.resolvedAt !== null
      ? visibleBlocker.resolvedAt
      : epochMsToInstant(command.now ?? Date.now());
  const guardedCommand = buildResolveBlockerCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    blockerId: visibleBlocker.id,
    request,
    resolvedAt,
  });
  return {
    status: "ready",
    commit: async () => settle(db, scope, await runGuardedMutation(d1, guardedCommand), visibleBlocker.id),
  };
}

/** `POST /api/v1/blockers/:blockerId/resolve`. */
export async function resolveBlocker(d1: D1Database, command: ChangeBlockerCommand): Promise<BlockerCommandOutcome> {
  return settlePrepared(await prepareResolveBlocker(d1, command));
}
