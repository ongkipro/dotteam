import { epochMsToInstant, transitionHandover, type HandoverAction } from "@dotteam/shared";
import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { normalizeName } from "@dotteam/shared/contracts/common";
import {
  HANDOVER_ID_MAX_LENGTH,
  HANDOVER_REJECTION_REASONS,
  HANDOVER_TASK_NOT_IN_PROJECT_MESSAGE,
  HANDOVER_TEAM_NOT_PARTICIPATING_MESSAGE,
  cancelHandoverRequestSchema,
  createHandoverRequestSchema,
  handoverTransitionRequestSchema,
  requestHandoverChangesRequestSchema,
  updateHandoverRequestSchema,
  type CreateHandoverRequest,
  type HandoverDetail,
  type UpdateHandoverRequest,
} from "@dotteam/shared/contracts/handovers";
import type { z } from "zod";
import { createDb, type DotteamDb } from "../../db/client";
import type { HandoverEventKind, HandoverStatus } from "../../db/coordination-schema";
import type { GuardedChildStatement, GuardedFieldError, GuardedMutationChanges } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { notificationChildren } from "../execution/notifications";
import {
  prepareGuardedCreate,
  prepareGuardedMutation,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { projectAcceptsTaskWrites } from "../tasks/task-authority";
import { addFieldError, emptyFieldErrors, fieldError, parseCommandRequest } from "../updates/update-request";
import {
  HANDOVER_EDITABLE_STATUSES,
  canEditHandover,
  handoverActor,
  holdsHandoverActionRole,
  mayActOnHandover,
} from "./handover-authority";
import {
  findHandoverDetail,
  handoverNotificationRecipients,
  loadHandoverProject,
  loadVisibleHandover,
  tasksInProject,
  type VisibleHandover,
} from "./handover-read";

// Handover commands (TASK-082, `domain.handovers`, AC-04, DEC-020, DEC-022,
// `B03-L2-08`): create a `draft`, edit it, and the transitions `offer`,
// `request_changes`, `acknowledge`, `close` and `cancel`. Order of checks: an
// inactive actor (403), a project or handover the actor cannot see, hidden or
// absent alike (404), authority (403: create by any member who sees the
// project; edit by the creator or a sending leader; `offer` by a sending
// leader; `request_changes`, `acknowledge` and `close` by a receiving leader;
// `cancel` by a sending leader, or the creator while `draft`), the
// Idempotency-Key and body (422); for a write on a handover, an
// `expectedVersion` ahead of the fresh read (409) and, at the version read,
// the status the action starts from, an open project for edit and offer, both
// teams still participating for offer, and linked tasks of the project (all
// 422) unless a committed receipt with the same key and payload replays.
// One guarded write then adds the `handover_event`, the notifications, audit,
// receipt and outbox, and decides in SQL: the actor still sees the project
// (`actor_sees_handover`, else 404), the status (`handover_in_statuses`), a
// receiving leader for the receiver actions (`handover_receiver_eligible`,
// else 403), a sending leader for edit, offer and cancel, or the creator for
// an edit while `draft`/`changes_requested` and a cancel while `draft`
// (`handover_sender_eligible`, else 403), both teams participating for create and offer
// (`handover_teams_participate`) and an open project for create, edit and
// offer (`project_accepts_task_writes`). Linked tasks must be of the
// handover's own project (the guard's scoped `handover_task` insert). Custody
// is the sending team in every status but `acknowledged` and `closed`; only
// `acknowledge` moves it (`handover_custody_check`). Every write bumps the
// version, so the state checked at `expectedVersion` is the state written over.

export const HANDOVER_OPERATIONS = {
  created: "handover.created",
  updated: "handover.updated",
  offer: "handover.offered",
  request_changes: "handover.changes_requested",
  acknowledge: "handover.acknowledged",
  close: "handover.closed",
  cancel: "handover.canceled",
} as const;

/** The `handover_event` kind each transition logs. */
const ACTION_EVENT_KIND: Readonly<Record<HandoverAction, HandoverEventKind>> = {
  offer: "offered",
  request_changes: "changes_requested",
  acknowledge: "acknowledged",
  close: "closed",
  cancel: "canceled",
};

/** Statuses each transition starts from, as the guard's `handover_in_statuses` re-checks. */
export const HANDOVER_ACTION_FROM_STATUSES: Readonly<Record<HandoverAction, readonly HandoverStatus[]>> = {
  offer: ["draft", "changes_requested"],
  request_changes: ["offered"],
  acknowledge: ["offered"],
  close: ["acknowledged"],
  cancel: ["draft", "offered", "changes_requested"],
};

const STORED_DATA_MESSAGE = "This handover cannot be saved. Reload and try again.";

interface HandoverCommandBase {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
  /** Server clock (epoch ms) for `offered_at` and `acknowledged_at`; defaults to `Date.now()`. */
  now?: number;
}

export interface CreateHandoverCommand extends HandoverCommandBase {
  projectId: string;
}

export interface ChangeHandoverCommand extends HandoverCommandBase {
  handoverId: string;
}

export type HandoverRejectionReason = (typeof HANDOVER_REJECTION_REASONS)[keyof typeof HANDOVER_REJECTION_REASONS];

export type HandoverCommandOutcome =
  | {
      ok: true;
      /** `true` when a committed command with the same key and payload was returned. */
      replayed: boolean;
      handover: HandoverDetail;
      version: number;
      mutationId: string;
    }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: HandoverRejectionReason }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

/**
 * A handover command after its checks: already decided (`resolved`), or
 * ready to run its single guarded write (`ready`). Exposed like the guard's
 * `prepare*` functions, so tests can land a concurrent write between the
 * checks and the write; the guarded write alone decides that race.
 */
export type PreparedHandoverCommand =
  | { status: "resolved"; outcome: HandoverCommandOutcome }
  | { status: "ready"; commit: () => Promise<HandoverCommandOutcome> };

interface GuardedCommandIdentity {
  actorId: string;
  transport: MutationTransport;
  idempotencyKey: string;
}

function invalid(fieldErrors: FieldErrors): HandoverCommandOutcome {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors };
}

function rejected(reason: HandoverRejectionReason): HandoverCommandOutcome {
  return { ok: false, code: "TRANSITION_REJECTED", reason };
}

function decided(outcome: HandoverCommandOutcome): PreparedHandoverCommand {
  return { status: "resolved", outcome };
}

/** A path id the guard could store (1-128 characters); anything else names no row. */
export function isHandoverPathId(value: string | undefined): value is string {
  return value !== undefined && value.length > 0 && value.length <= HANDOVER_ID_MAX_LENGTH;
}

function handoverEventChild(kind: HandoverEventKind, reason: string | null): GuardedChildStatement<"handover"> {
  return { kind: "insert", table: "handover_event", values: { kind, reason } };
}

/**
 * The guarded create of a new `draft`: the linked tasks, the `created`
 * event, and the conditions that the actor sees the project, both teams
 * participate and the project accepts writes. No notification: a draft is
 * not offered yet.
 */
export function buildCreateHandoverCommand(
  input: GuardedCommandIdentity & { projectId: string; request: CreateHandoverRequest },
): GuardedCreateCommand<"handover"> {
  const { request } = input;
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: HANDOVER_OPERATIONS.created,
    resourceTable: "handover",
    values: {
      project_id: input.projectId,
      title: request.title,
      title_normalized: normalizeName(request.title),
      sending_team_id: request.sendingTeamId,
      receiving_team_id: request.receivingTeamId,
      deliverables: request.deliverables,
      acceptance_criteria: request.acceptanceCriteria,
      pending_items: request.pendingItems,
    },
    children: [
      ...request.taskIds.map(
        (taskId): GuardedChildStatement<"handover"> => ({
          kind: "insert",
          table: "handover_task",
          values: { task_id: taskId },
        }),
      ),
      handoverEventChild("created", null),
    ],
    rootConditions: [
      { kind: "actor_sees_handover" },
      { kind: "project_accepts_task_writes" },
      { kind: "handover_teams_participate" },
    ],
  };
}

/**
 * The guarded edit of an unoffered handover. `currentTaskIds` are the links
 * read at `expectedVersion`; a new `taskIds` set becomes link deletes and
 * inserts. The digest covers the request, so a retry of a committed edit
 * replays although the links it derived from changed.
 */
export function buildUpdateHandoverCommand(
  input: GuardedCommandIdentity & {
    handoverId: string;
    currentTaskIds: readonly string[];
    request: UpdateHandoverRequest;
  },
): GuardedMutationCommand<"handover"> {
  const { request } = input;
  const changes: GuardedMutationChanges<"handover"> = {};
  if (request.title !== undefined) {
    changes.title = request.title;
    changes.title_normalized = normalizeName(request.title);
  }
  if (request.deliverables !== undefined) changes.deliverables = request.deliverables;
  if (request.acceptanceCriteria !== undefined) changes.acceptance_criteria = request.acceptanceCriteria;
  if (request.pendingItems !== undefined) changes.pending_items = request.pendingItems;

  const children: GuardedChildStatement<"handover">[] = [];
  if (request.taskIds !== undefined) {
    const next = new Set(request.taskIds);
    const current = new Set(input.currentTaskIds);
    for (const taskId of input.currentTaskIds) {
      if (!next.has(taskId)) {
        children.push({ kind: "delete", table: "handover_task", where: { task_id: taskId } });
      }
    }
    for (const taskId of request.taskIds) {
      if (!current.has(taskId)) {
        children.push({ kind: "insert", table: "handover_task", values: { task_id: taskId } });
      }
    }
  }
  children.push(handoverEventChild("updated", null));
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: HANDOVER_OPERATIONS.updated,
    resourceTable: "handover",
    resourceId: input.handoverId,
    expectedVersion: request.expectedVersion,
    changes,
    children,
    rootConditions: [
      { kind: "actor_sees_handover" },
      { kind: "project_accepts_task_writes" },
      { kind: "handover_in_statuses", statuses: HANDOVER_EDITABLE_STATUSES },
      // The creator edits whenever the handover is editable at all.
      { kind: "handover_sender_eligible", creatorStatuses: HANDOVER_EDITABLE_STATUSES },
    ],
    requestPayload: { handoverId: input.handoverId, request },
  };
}

/** The guard conditions of each transition (`B03-L2-08`). */
function transitionConditions(action: HandoverAction): GuardedRootCondition[] {
  const conditions: GuardedRootCondition[] = [
    { kind: "actor_sees_handover" },
    { kind: "handover_in_statuses", statuses: HANDOVER_ACTION_FROM_STATUSES[action] },
  ];
  switch (action) {
    case "offer":
      conditions.push(
        { kind: "project_accepts_task_writes" },
        { kind: "handover_teams_participate" },
        // Only a sending leader offers; the creator alone never does.
        { kind: "handover_sender_eligible", creatorStatuses: [] },
      );
      break;
    case "request_changes":
    case "acknowledge":
    case "close":
      conditions.push({ kind: "handover_receiver_eligible" });
      break;
    case "cancel":
      // A sending leader cancels; the creator only a `draft`.
      conditions.push({ kind: "handover_sender_eligible", creatorStatuses: ["draft"] });
      break;
  }
  return conditions;
}

/**
 * The guarded update of one transition: the new status and custody, the
 * offer or acknowledgment instant, the event (with its reason) and the
 * notifications to `recipientUserIds` (never the actor). The digest covers
 * the request, so a retry replays although `now` and the recipients moved.
 */
export function buildHandoverTransitionCommand(
  input: GuardedCommandIdentity & {
    handoverId: string;
    action: HandoverAction;
    expectedVersion: number;
    status: HandoverStatus;
    custodyTeamId: string;
    reason: string | null;
    now: string;
    recipientUserIds: readonly string[];
  },
): GuardedMutationCommand<"handover"> {
  const changes: GuardedMutationChanges<"handover"> = {
    status: input.status,
    custody_team_id: input.custodyTeamId,
  };
  if (input.action === "offer") changes.offered_at = input.now;
  if (input.action === "acknowledge") changes.acknowledged_at = input.now;
  const notificationKind =
    input.action === "offer"
      ? "handover_offered"
      : input.action === "request_changes"
        ? "handover_changes_requested"
        : input.action === "acknowledge"
          ? "handover_acknowledged"
          : null;
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: HANDOVER_OPERATIONS[input.action],
    resourceTable: "handover",
    resourceId: input.handoverId,
    expectedVersion: input.expectedVersion,
    changes,
    children: [
      handoverEventChild(ACTION_EVENT_KIND[input.action], input.reason),
      ...(notificationKind === null
        ? []
        : notificationChildren("handover", {
            actorId: input.actorId,
            kind: notificationKind,
            recipientUserIds: input.recipientUserIds,
          })),
    ],
    rootConditions: transitionConditions(input.action),
    requestPayload: {
      handoverId: input.handoverId,
      action: input.action,
      expectedVersion: input.expectedVersion,
      reason: input.reason,
    },
  };
}

/** Request field of each guarded `handover` column. */
const GUARD_COLUMN_FIELDS: Readonly<Record<string, string>> = {
  title: "title",
  title_normalized: "title",
  sending_team_id: "sendingTeamId",
  receiving_team_id: "receivingTeamId",
  deliverables: "deliverables",
  acceptance_criteria: "acceptanceCriteria",
  pending_items: "pendingItems",
};

/** Maps guard field errors (a stored-data rule after request validation) to request fields. */
function guardFieldErrors(errors: readonly GuardedFieldError[]): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const { field } of errors) {
    const [head, column] = field.split(".");
    const requestField =
      (head === "values" || head === "changes") && column !== undefined
        ? (GUARD_COLUMN_FIELDS[column] ?? "body")
        : head?.startsWith("children")
          ? "taskIds"
          : "body";
    addFieldError(fieldErrors, requestField, STORED_DATA_MESSAGE);
  }
  return fieldErrors;
}

/** Maps the guarded write's result; a success re-reads the handover under the caller's visibility. */
async function settle(db: DotteamDb, scope: ActorScope, result: GuardedMutationResult): Promise<HandoverCommandOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED":
        return invalid(guardFieldErrors(result.fieldErrors));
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
          case "actor_sees_handover":
            return { ok: false, code: "NOT_FOUND" };
          case "handover_receiver_eligible":
          case "handover_sender_eligible":
            return { ok: false, code: "FORBIDDEN" };
          case "handover_in_statuses":
            return rejected(HANDOVER_REJECTION_REASONS.invalidStatus);
          case "project_accepts_task_writes":
            return rejected(HANDOVER_REJECTION_REASONS.projectClosed);
          case "handover_teams_participate":
            return rejected(HANDOVER_REJECTION_REASONS.teamNotParticipating);
          default:
            throw new Error(`handover command got unexpected root condition ${result.condition}`);
        }
    }
  }
  // The handover as it is now (also on replay); handovers are never deleted.
  const current = await findHandoverDetail(db, scope, result.result.resourceId);
  if (current === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  return {
    ok: true,
    replayed: result.replayed,
    handover: current,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

/**
 * A request the stored state refuses: the replay of a committed command with
 * the same key and payload (a retry after the state moved on), the key's
 * conflict when it was used for another payload, else `refusal`. Only
 * reads the receipt through the guard's pre-check; never writes.
 */
async function replayOrRefuse(
  db: DotteamDb,
  scope: ActorScope,
  prepared: PreparedGuardedMutation,
  refusal: HandoverCommandOutcome,
): Promise<HandoverCommandOutcome> {
  if (
    prepared.status === "resolved" &&
    ((prepared.result.ok && prepared.result.replayed) || (!prepared.result.ok && prepared.result.code === "IDEMPOTENCY_CONFLICT"))
  ) {
    return settle(db, scope, prepared.result);
  }
  return refusal;
}

async function readyCommand(
  db: DotteamDb,
  scope: ActorScope,
  prepare: () => Promise<PreparedGuardedMutation>,
): Promise<PreparedHandoverCommand> {
  const prepared = await prepare();
  if (prepared.status === "resolved") {
    return decided(await settle(db, scope, prepared.result));
  }
  return {
    status: "ready",
    commit: async () => settle(db, scope, await prepared.commit()),
  };
}

function parse<Request>(command: HandoverCommandBase, schema: z.ZodType<Request, unknown>) {
  const parsed = parseCommandRequest(command, schema);
  return parsed.ok ? parsed : { ok: false as const, outcome: invalid(parsed.fieldErrors) };
}

/** Field errors for teams outside the project and tasks of another project, or `null`. */
async function createInputErrors(
  db: DotteamDb,
  projectId: string,
  participatingTeamIds: readonly string[],
  request: CreateHandoverRequest,
): Promise<FieldErrors | null> {
  const fieldErrors = emptyFieldErrors();
  if (!participatingTeamIds.includes(request.sendingTeamId)) {
    addFieldError(fieldErrors, "sendingTeamId", HANDOVER_TEAM_NOT_PARTICIPATING_MESSAGE);
  }
  if (!participatingTeamIds.includes(request.receivingTeamId)) {
    addFieldError(fieldErrors, "receivingTeamId", HANDOVER_TEAM_NOT_PARTICIPATING_MESSAGE);
  }
  const inProject = await tasksInProject(db, projectId, request.taskIds);
  if (request.taskIds.some((taskId) => !inProject.has(taskId))) {
    addFieldError(fieldErrors, "taskIds", HANDOVER_TASK_NOT_IN_PROJECT_MESSAGE);
  }
  return Object.keys(fieldErrors).length > 0 ? fieldErrors : null;
}

/** Checks of `POST /api/v1/projects/:projectId/handovers`: a new `draft` at version 1. */
export async function prepareCreateHandover(
  d1: D1Database,
  command: CreateHandoverCommand,
): Promise<PreparedHandoverCommand> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return decided({ ok: false, code: "FORBIDDEN" });
  }
  const handoverProject = isHandoverPathId(command.projectId)
    ? await loadHandoverProject(db, scope, command.projectId)
    : null;
  if (handoverProject === null) {
    return decided({ ok: false, code: "NOT_FOUND" });
  }
  const parsed = parse(command, createHandoverRequestSchema);
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  const guardedCommand = buildCreateHandoverCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    projectId: handoverProject.id,
    request,
  });
  const refusal = !projectAcceptsTaskWrites(handoverProject.lifecycle)
    ? rejected(HANDOVER_REJECTION_REASONS.projectClosed)
    : await createInputErrors(db, handoverProject.id, handoverProject.teamIds, request).then((errors) =>
        errors === null ? null : invalid(errors),
      );
  if (refusal !== null) {
    return decided(await replayOrRefuse(db, scope, await prepareGuardedCreate(d1, guardedCommand), refusal));
  }
  return readyCommand(db, scope, () => prepareGuardedCreate(d1, guardedCommand));
}

export async function createHandover(d1: D1Database, command: CreateHandoverCommand): Promise<HandoverCommandOutcome> {
  return settlePrepared(await prepareCreateHandover(d1, command));
}

function settlePrepared(prepared: PreparedHandoverCommand): Promise<HandoverCommandOutcome> | HandoverCommandOutcome {
  return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
}

type LoadedHandover =
  | { ok: true; db: DotteamDb; scope: ActorScope; visibleHandover: VisibleHandover }
  | { ok: false; outcome: HandoverCommandOutcome };

/** Scope (403) and the visible handover (404). */
async function loadHandover(d1: D1Database, command: ChangeHandoverCommand): Promise<LoadedHandover> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return { ok: false, outcome: { ok: false, code: "FORBIDDEN" } };
  }
  const visibleHandover = isHandoverPathId(command.handoverId)
    ? await loadVisibleHandover(db, scope, command.handoverId)
    : null;
  if (visibleHandover === null) {
    return { ok: false, outcome: { ok: false, code: "NOT_FOUND" } };
  }
  return { ok: true, db, scope, visibleHandover };
}

/**
 * Checks of `PATCH /api/v1/handovers/:handoverId`: the creator or a sending
 * leader edits title, texts or the linked-task set while `draft` or
 * `changes_requested` on an open project.
 */
export async function prepareUpdateHandover(
  d1: D1Database,
  command: ChangeHandoverCommand,
): Promise<PreparedHandoverCommand> {
  const loaded = await loadHandover(d1, command);
  if (!loaded.ok) {
    return decided(loaded.outcome);
  }
  const { db, scope, visibleHandover } = loaded;
  if (!canEditHandover(scope, visibleHandover)) {
    return decided({ ok: false, code: "FORBIDDEN" });
  }
  const parsed = parse(command, updateHandoverRequestSchema);
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > visibleHandover.version) {
    return decided({ ok: false, code: "VERSION_CONFLICT" });
  }
  const guardedCommand = buildUpdateHandoverCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    handoverId: visibleHandover.id,
    currentTaskIds: visibleHandover.taskIds,
    request,
  });
  if (request.expectedVersion === visibleHandover.version) {
    let refusal: HandoverCommandOutcome | null = null;
    if (!(HANDOVER_EDITABLE_STATUSES as readonly string[]).includes(visibleHandover.status)) {
      refusal = rejected(HANDOVER_REJECTION_REASONS.invalidStatus);
    } else if (!projectAcceptsTaskWrites(visibleHandover.projectLifecycle)) {
      refusal = rejected(HANDOVER_REJECTION_REASONS.projectClosed);
    } else if (request.taskIds !== undefined) {
      const inProject = await tasksInProject(db, visibleHandover.projectId, request.taskIds);
      if (request.taskIds.some((taskId) => !inProject.has(taskId))) {
        refusal = invalid(fieldError("taskIds", HANDOVER_TASK_NOT_IN_PROJECT_MESSAGE));
      }
    }
    if (refusal !== null) {
      return decided(refusal);
    }
  }
  // An older `expectedVersion` goes to the guard, which replays its receipt or answers 409.
  return readyCommand(db, scope, () => prepareGuardedMutation(d1, guardedCommand));
}

export async function updateHandover(d1: D1Database, command: ChangeHandoverCommand): Promise<HandoverCommandOutcome> {
  return settlePrepared(await prepareUpdateHandover(d1, command));
}

/** The request schema of each transition. */
const TRANSITION_SCHEMAS: Readonly<
  Record<HandoverAction, z.ZodType<{ expectedVersion: number; reason?: string | undefined }, unknown>>
> = {
  offer: handoverTransitionRequestSchema,
  request_changes: requestHandoverChangesRequestSchema,
  acknowledge: handoverTransitionRequestSchema,
  close: handoverTransitionRequestSchema,
  cancel: cancelHandoverRequestSchema,
};

/** Who is told about each transition (`close` and `cancel`: nobody). */
function recipientsOf(
  db: DotteamDb,
  action: HandoverAction,
  visibleHandover: VisibleHandover,
): Promise<string[]> | string[] {
  switch (action) {
    // The receiving leaders who may acknowledge (the `owner` when the team has none).
    case "offer":
      return handoverNotificationRecipients(db, {
        projectId: visibleHandover.projectId,
        leaderTeamId: visibleHandover.receivingTeamId,
        alsoUserId: null,
      });
    // The sending leaders who keep custody and may re-offer, and the creator.
    case "request_changes":
    case "acknowledge":
      return handoverNotificationRecipients(db, {
        projectId: visibleHandover.projectId,
        leaderTeamId: visibleHandover.sendingTeamId,
        alsoUserId: visibleHandover.createdByUserId,
      });
    case "close":
    case "cancel":
      return [];
  }
}

/**
 * Checks of `POST /api/v1/handovers/:handoverId/<action>`: the team role
 * (403), body (422), `expectedVersion` (409; an older one goes to the guard,
 * which replays the actor's committed receipt or answers 409), then at the
 * version read the full authority (403), the status the action starts from,
 * and for `offer` an open project with both teams still participating (422).
 */
export async function prepareHandoverTransition(
  d1: D1Database,
  command: ChangeHandoverCommand & { action: HandoverAction },
): Promise<PreparedHandoverCommand> {
  const loaded = await loadHandover(d1, command);
  if (!loaded.ok) {
    return decided(loaded.outcome);
  }
  const { db, scope, visibleHandover } = loaded;
  const { action } = command;
  if (!holdsHandoverActionRole(scope, visibleHandover, action)) {
    return decided({ ok: false, code: "FORBIDDEN" });
  }
  const parsed = parse(command, TRANSITION_SCHEMAS[action]);
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > visibleHandover.version) {
    return decided({ ok: false, code: "VERSION_CONFLICT" });
  }
  const reason = request.reason ?? null;
  const identity = { actorId: scope.userId, transport: command.transport, idempotencyKey };
  if (request.expectedVersion < visibleHandover.version) {
    // A retry of a committed transition replays its receipt; anything else is stale (409).
    const stale = buildHandoverTransitionCommand({
      ...identity,
      handoverId: visibleHandover.id,
      action,
      expectedVersion: request.expectedVersion,
      status: visibleHandover.status,
      custodyTeamId: visibleHandover.sendingTeamId,
      reason,
      now: epochMsToInstant(command.now ?? Date.now()),
      recipientUserIds: [],
    });
    return readyCommand(db, scope, () => prepareGuardedMutation(d1, stale));
  }
  // At the version read: the full authority (a creator who is no sending
  // leader cancels only a `draft`, else 403), then the status (422).
  if (!mayActOnHandover(scope, visibleHandover, action)) {
    return decided({ ok: false, code: "FORBIDDEN" });
  }
  const decision = transitionHandover({
    handover: {
      status: visibleHandover.status,
      sending_team_id: visibleHandover.sendingTeamId,
      receiving_team_id: visibleHandover.receivingTeamId,
      created_by_user_id: visibleHandover.createdByUserId,
    },
    action,
    actor: handoverActor(scope),
    ...(reason === null ? {} : { reason }),
  });
  if (!decision.ok) {
    switch (decision.error.code) {
      case "FORBIDDEN":
        return decided({ ok: false, code: "FORBIDDEN" });
      case "VALIDATION_FAILED":
        return decided(invalid(fieldError("reason", decision.error.message)));
      default:
        return decided(rejected(HANDOVER_REJECTION_REASONS.invalidStatus));
    }
  }
  if (action === "offer") {
    if (!projectAcceptsTaskWrites(visibleHandover.projectLifecycle)) {
      return decided(rejected(HANDOVER_REJECTION_REASONS.projectClosed));
    }
    const handoverProject = await loadHandoverProject(db, scope, visibleHandover.projectId);
    // Lost sight of the project since the handover read: hidden = absent (AC-14).
    if (handoverProject === null) {
      return decided({ ok: false, code: "NOT_FOUND" });
    }
    const { teamIds } = handoverProject;
    if (!teamIds.includes(visibleHandover.sendingTeamId) || !teamIds.includes(visibleHandover.receivingTeamId)) {
      return decided(rejected(HANDOVER_REJECTION_REASONS.teamNotParticipating));
    }
  }
  const guardedCommand = buildHandoverTransitionCommand({
    ...identity,
    handoverId: visibleHandover.id,
    action,
    expectedVersion: request.expectedVersion,
    status: decision.value.status,
    custodyTeamId: decision.value.custody_team_id,
    reason: decision.value.reason,
    now: epochMsToInstant(command.now ?? Date.now()),
    recipientUserIds: await recipientsOf(db, action, visibleHandover),
  });
  return readyCommand(db, scope, () => prepareGuardedMutation(d1, guardedCommand));
}

export async function transitionHandoverCommand(
  d1: D1Database,
  command: ChangeHandoverCommand & { action: HandoverAction },
): Promise<HandoverCommandOutcome> {
  return settlePrepared(await prepareHandoverTransition(d1, command));
}
