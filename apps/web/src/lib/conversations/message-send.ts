import { normalizeName } from "@dotteam/shared/contracts/common";
import {
  CONVERSATION_ID_MAX_LENGTH,
  sendMessageRequestSchema,
  type SendMessageResponse,
} from "@dotteam/shared/contracts/conversations";
import { sql } from "drizzle-orm";
import { readScopedRows } from "../coordination/scoped-statements";
import { runGuardedCreate } from "../guarded-mutation";
import { roomAccessSql, type RoomAccess } from "../permissions/conversation-access-sql";
import { visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";
import { parseCommandRequest } from "../updates/update-request";
import { refusalOf, rejected, type ConversationRefusal, type RoomCommand } from "./room-commands";
import { readConversation } from "./room-read";

// Sending a message or a reply (TASK-189, `api.messages`, AC-22, `HM-R2`,
// `HM-L1-04`, DEC-036). After the request shape (422) every check is the
// guard's and runs again inside the write: reader (404), member (403), the
// stored receipt, an open room (422), the reply target (404), the mentioned
// people (422) and the rate window (429). The message, its mentions, the count
// of the window, the Inbox rows of its recipients and the author's follow of the
// thread (TASK-113, `HM-R4`) commit together or not at all.

export const MESSAGE_SENT_OPERATION = "message.sent";

export type SendMessageOutcome = SendMessageResponse | ConversationRefusal;

/** The number of a stored message, for an actor who is still a member of its room. */
async function sequenceFor(
  d1: D1Database,
  actorId: string,
  messageId: string,
): Promise<{ ok: true; sequence: number } | ConversationRefusal> {
  const access = (rule: RoomAccess) =>
    visibilitySqlToDrizzle(
      roomAccessSql(rule, { sql: "?", params: [actorId] }, { sql: `"message"."conversation_id"`, params: [] }, "actor"),
    );
  const [[row]] = await readScopedRows<[{ sequence: number; is_member: number }[]]>(d1, [
    sql`SELECT "message"."sequence", ${access("member")} AS "is_member" FROM "message"
      WHERE "message"."id" = ${messageId} AND ${access("reader")}`,
  ]);
  if (row === undefined) {
    return { ok: false, code: "NOT_FOUND" };
  }
  return row.is_member === 1 ? { ok: true, sequence: row.sequence } : { ok: false, code: "FORBIDDEN" };
}

/** `POST /api/v1/conversations/:conversationId/messages`: one post or reply; the answer holds ids only. */
export async function sendMessage(d1: D1Database, command: RoomCommand): Promise<SendMessageOutcome> {
  const startedMs = Date.now();
  const parsed = parseCommandRequest(command, sendMessageRequestSchema);
  if (!parsed.ok) {
    return { ok: false, code: "VALIDATION_FAILED", fieldErrors: parsed.fieldErrors };
  }
  const { actorId, transport, conversationId } = command;
  if (conversationId.length === 0 || conversationId.length > CONVERSATION_ID_MAX_LENGTH) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const { idempotencyKey, request } = parsed;
  const { text, rootId, mentionUserIds } = request;
  const result = await runGuardedCreate(d1, {
    actorId,
    transport,
    idempotencyKey,
    operation: MESSAGE_SENT_OPERATION,
    resourceTable: "message",
    values: {
      conversation_id: conversationId,
      root_message_id: rootId ?? null,
      body: text,
      body_normalized: normalizeName(text),
    },
    rootConditions: [
      { kind: "conversation_readable" },
      { kind: "conversation_member" },
      { kind: "conversation_writable" },
      { kind: "message_reply_root" },
      ...(mentionUserIds.length === 0
        ? []
        : [{ kind: "mentioned_users_in_conversation", userIds: mentionUserIds } as const]),
      { kind: "conversation_rate_open" },
    ],
    children: [
      { kind: "set", table: "conversation_rate_limit" },
      ...mentionUserIds.map((userId) => ({ kind: "insert", table: "message_mention", values: { user_id: userId } }) as const),
      { kind: "set", table: "notification" },
      { kind: "set", table: "thread_subscription" },
    ],
    // A create digest has no row id, so the room is part of the request: the same key in another room is a conflict.
    requestPayload: { conversationId, ...request },
  });
  if (!result.ok) {
    if (result.code === "PRECONDITION_FAILED" && result.condition === "conversation_writable") {
      // The kind of a room never changes, so it tells why this one is closed.
      const room = await readConversation(d1, actorId, conversationId);
      if (room === null) {
        return { ok: false, code: "NOT_FOUND" };
      }
      return rejected(room.kind === "project" ? "projectClosed" : "archived");
    }
    return refusalOf(result, "message_send", startedMs);
  }
  const { resourceId: messageId, mutationId } = result.result;
  const stored = await sequenceFor(d1, actorId, messageId);
  return stored.ok ? { ok: true, messageId, sequence: stored.sequence, mutationId } : stored;
}
