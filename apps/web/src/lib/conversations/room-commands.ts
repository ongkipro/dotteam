import { epochMsToInstant } from "@dotteam/shared";
import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  CONVERSATION_ID_MAX_LENGTH,
  CONVERSATION_NAME_TAKEN_MESSAGE,
  CONVERSATION_RATE_LIMITS,
  CONVERSATION_REJECTION_REASONS,
  MESSAGE_MENTION_NOT_ELIGIBLE_MESSAGE,
  archiveConversationRequestSchema,
  openConversationRequestSchema,
  renameConversationRequestSchema,
  type ConversationDetail,
  type ConversationRateBucket,
  type OpenConversationRequest,
} from "@dotteam/shared/contracts/conversations";
import type { GuardedMutationChanges } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import {
  prepareGuardedMutation,
  runGuardedCreate,
  type GuardedCreateCommand,
  type GuardedMutationFailure,
} from "../guarded-mutation";
import { fieldError, parseCommandRequest } from "../updates/update-request";
import { readConversation } from "./room-read";

// Room commands (TASK-194, `api.conversation-rooms`, AC-21, `HM-R2`, DEC-036,
// DEC-039): open a team channel or a project discussion, rename and archive a
// channel. After the request shape (422) every check is the guard's: access
// (404, 403), then the stored receipt, the version (409), the state of the
// room (422) and the rate window (429), each again inside the write. No room
// is looked up before the guard has judged access and the receipt.

export const CONVERSATION_OPERATIONS = {
  created: "conversation.created",
  renamed: "conversation.renamed",
  archived: "conversation.archived",
} as const;

export const CONVERSATION_NOT_SAVED_MESSAGE = "This conversation could not be saved. Reload and try again.";

export interface ConversationCommand {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

export interface RoomCommand extends ConversationCommand {
  /** The room id of the path. */
  conversationId: string;
}

export type ConversationRefusal =
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "IDEMPOTENCY_CONFLICT"; reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED" }
  | {
      ok: false;
      code: "TRANSITION_REJECTED";
      reason: (typeof CONVERSATION_REJECTION_REASONS)[keyof typeof CONVERSATION_REJECTION_REASONS];
    }
  | { ok: false; code: "RATE_LIMITED"; retryAfterSeconds: number };

/** `mutationId` is `null` for a room that already existed. */
export type OpenRoomOutcome = { ok: true; conversation: ConversationDetail; mutationId: string | null } | ConversationRefusal;

export type RoomCommandOutcome =
  | { ok: true; conversation: ConversationDetail; version: number; mutationId: string }
  | ConversationRefusal;

/**
 * Seconds until the window of `bucket` that held the request's start ends. If
 * it ended meanwhile the next window is open, so a retry may follow at once.
 */
export function retryAfterSeconds(bucket: ConversationRateBucket, startedMs: number, nowMs: number): number {
  const windowMs = CONVERSATION_RATE_LIMITS[bucket].windowSeconds * 1000;
  const endMs = (Math.floor(startedMs / windowMs) + 1) * windowMs;
  return Math.max(1, Math.ceil((endMs - nowMs) / 1000));
}

export function rejected(reason: keyof typeof CONVERSATION_REJECTION_REASONS): ConversationRefusal {
  return { ok: false, code: "TRANSITION_REJECTED", reason: CONVERSATION_REJECTION_REASONS[reason] };
}

/** The answer of `HM-R2` to a refused write of a room or message that began at `startedMs` and counts in `bucket`. */
export function refusalOf(
  failure: GuardedMutationFailure,
  bucket: ConversationRateBucket,
  startedMs: number,
): ConversationRefusal {
  switch (failure.code) {
    case "FORBIDDEN":
    case "NOT_FOUND":
    case "VERSION_CONFLICT":
      return { ok: false, code: failure.code };
    case "IDEMPOTENCY_CONFLICT":
      return {
        ok: false,
        code: failure.code,
        reason: failure.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
      };
    case "VALIDATION_FAILED": {
      // The request passed its schema, so a stored-data rule refused the write.
      const taken = failure.fieldErrors.some(({ field }) => field === "changes.name_normalized");
      return {
        ok: false,
        code: failure.code,
        fieldErrors: taken ? fieldError("name", CONVERSATION_NAME_TAKEN_MESSAGE) : fieldError("body", CONVERSATION_NOT_SAVED_MESSAGE),
      };
    }
    case "PRECONDITION_FAILED":
      switch (failure.condition) {
        case "conversation_readable":
        case "conversation_project_visible":
        case "conversation_team_exists":
        case "message_reply_root":
          return { ok: false, code: "NOT_FOUND" };
        case "conversation_member":
        case "conversation_administrable":
        case "conversation_team_administrable":
        case "conversation_project_leader":
          return { ok: false, code: "FORBIDDEN" };
        case "conversation_project_open":
          return rejected("projectClosed");
        case "conversation_writable":
          return rejected("archived");
        case "mentioned_users_in_conversation":
          return {
            ok: false,
            code: "VALIDATION_FAILED",
            fieldErrors: fieldError("mentionUserIds", MESSAGE_MENTION_NOT_ELIGIBLE_MESSAGE),
          };
        case "conversation_rate_open":
          return {
            ok: false,
            code: "RATE_LIMITED",
            retryAfterSeconds: retryAfterSeconds(bucket, startedMs, Date.now()),
          };
        default:
          throw new Error(`room command got unexpected root condition ${failure.condition}`);
      }
  }
}

type RoomCreate = Pick<GuardedCreateCommand<"conversation">, "values" | "rootConditions" | "children">;

function roomCreate(request: OpenConversationRequest): RoomCreate {
  if (request.kind === "project") {
    return {
      values: { kind: "project", project_id: request.projectId },
      rootConditions: [
        { kind: "conversation_project_visible" },
        { kind: "conversation_project_leader" },
        { kind: "conversation_project_open" },
      ],
    };
  }
  const { teamId, name } = request;
  return {
    values: { kind: "team", team_id: teamId, name, name_normalized: normalizeName(name) },
    rootConditions: [
      { kind: "conversation_team_administrable" },
      { kind: "conversation_team_exists" },
      { kind: "conversation_rate_open" },
    ],
    children: [{ kind: "set", table: "conversation_rate_limit" }],
  };
}

/** The room of that team and name, or of that project, when this actor reads it now (`HM-R1`). */
async function findExistingRoom(
  d1: D1Database,
  actorId: string,
  request: OpenConversationRequest,
): Promise<ConversationDetail | null> {
  const lookup =
    request.kind === "team"
      ? d1
          .prepare(`SELECT "id" FROM "conversation" WHERE "team_id" = ? AND "name_normalized" = ?`)
          .bind(request.teamId, normalizeName(request.name))
      : d1.prepare(`SELECT "id" FROM "conversation" WHERE "project_id" = ?`).bind(request.projectId);
  const id = await lookup.first<string>("id");
  return id === null ? null : readConversation(d1, actorId, id);
}

/** Refusals an existing room outranks: the unique index, a closed project and a full window. */
function mayHaveRoom(failure: GuardedMutationFailure): boolean {
  return (
    failure.code === "VALIDATION_FAILED" ||
    (failure.code === "PRECONDITION_FAILED" &&
      (failure.condition === "conversation_project_open" || failure.condition === "conversation_rate_open"))
  );
}

/** `POST /api/v1/conversations`: a new room, or the one that exists, which counts and records nothing. */
export async function openRoom(d1: D1Database, command: ConversationCommand): Promise<OpenRoomOutcome> {
  const startedMs = Date.now();
  const parsed = parseCommandRequest(command, openConversationRequestSchema);
  if (!parsed.ok) {
    return { ok: false, code: "VALIDATION_FAILED", fieldErrors: parsed.fieldErrors };
  }
  const { idempotencyKey, request } = parsed;
  const { actorId, transport } = command;
  const result = await runGuardedCreate(d1, {
    actorId,
    transport,
    idempotencyKey,
    operation: CONVERSATION_OPERATIONS.created,
    resourceTable: "conversation",
    ...roomCreate(request),
    requestPayload: request,
  });
  if (!result.ok) {
    const existing = mayHaveRoom(result) ? await findExistingRoom(d1, actorId, request) : null;
    return existing === null ? refusalOf(result, "team_room_create", startedMs) : { ok: true, conversation: existing, mutationId: null };
  }
  const conversation = await readConversation(d1, actorId, result.result.resourceId);
  return conversation === null
    ? { ok: false, code: "NOT_FOUND" }
    : { ok: true, conversation, mutationId: result.result.mutationId };
}

interface RoomChange {
  operation: string;
  idempotencyKey: string;
  request: { expectedVersion: number };
  changes: GuardedMutationChanges<"conversation">;
}

async function changeRoom(d1: D1Database, command: RoomCommand, change: RoomChange): Promise<RoomCommandOutcome> {
  const startedMs = Date.now();
  const { actorId, transport, conversationId } = command;
  if (conversationId.length === 0 || conversationId.length > CONVERSATION_ID_MAX_LENGTH) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const { expectedVersion } = change.request;
  const prepared = await prepareGuardedMutation(d1, {
    actorId,
    transport,
    idempotencyKey: change.idempotencyKey,
    operation: change.operation,
    resourceTable: "conversation",
    resourceId: conversationId,
    expectedVersion,
    changes: change.changes,
    rootConditions: [
      { kind: "conversation_readable" },
      { kind: "conversation_administrable" },
      { kind: "conversation_writable" },
    ],
    requestPayload: change.request,
  });
  const decided = prepared.status === "resolved" ? prepared.result : null;
  // Access and the receipt are judged. A discussion takes neither command,
  // open or closed; its kind never changes, so no later step can differ.
  if (
    decided === null ||
    (!decided.ok && decided.code === "PRECONDITION_FAILED" && decided.condition === "conversation_writable")
  ) {
    const room = await readConversation(d1, actorId, conversationId);
    if (room === null) {
      return { ok: false, code: "NOT_FOUND" };
    }
    if (room.kind === "project") {
      return room.version === expectedVersion ? rejected("projectDiscussion") : { ok: false, code: "VERSION_CONFLICT" };
    }
  }
  const result = prepared.status === "resolved" ? prepared.result : await prepared.commit();
  if (!result.ok) {
    return refusalOf(result, "team_room_create", startedMs);
  }
  // The room as it is now, also on a replay.
  const conversation = await readConversation(d1, actorId, conversationId);
  return conversation === null
    ? { ok: false, code: "NOT_FOUND" }
    : { ok: true, conversation, version: result.result.version, mutationId: result.result.mutationId };
}

/** `PATCH /api/v1/conversations/:conversationId`: a new name of a team channel. */
export async function renameRoom(d1: D1Database, command: RoomCommand): Promise<RoomCommandOutcome> {
  const parsed = parseCommandRequest(command, renameConversationRequestSchema);
  if (!parsed.ok) {
    return { ok: false, code: "VALIDATION_FAILED", fieldErrors: parsed.fieldErrors };
  }
  const { idempotencyKey, request } = parsed;
  return changeRoom(d1, command, {
    operation: CONVERSATION_OPERATIONS.renamed,
    idempotencyKey,
    request,
    changes: { name: request.name, name_normalized: normalizeName(request.name) },
  });
}

/** `POST /api/v1/conversations/:conversationId/archive`: the channel stays readable and takes no more messages. */
export async function archiveRoom(d1: D1Database, command: RoomCommand): Promise<RoomCommandOutcome> {
  const parsed = parseCommandRequest(command, archiveConversationRequestSchema);
  if (!parsed.ok) {
    return { ok: false, code: "VALIDATION_FAILED", fieldErrors: parsed.fieldErrors };
  }
  const { idempotencyKey, request } = parsed;
  return changeRoom(d1, command, {
    operation: CONVERSATION_OPERATIONS.archived,
    idempotencyKey,
    request,
    changes: { archived_at: epochMsToInstant(Date.now()), archived_by_user_id: command.actorId },
  });
}
