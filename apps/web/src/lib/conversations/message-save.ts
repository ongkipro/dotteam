import {
  messageSaveRequestSchema,
  type ConversationKind,
  type MessageSaveResponse,
  type SavedMessage,
} from "@dotteam/shared/contracts/conversations";
import { sql, type SQL } from "drizzle-orm";
import type { CursorPosition } from "../api/cursor";
import { readScopedRows } from "../coordination/scoped-statements";
import { roomAccessSql } from "../permissions/conversation-access-sql";
import { visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";
import { parsePersonalStateBody, type PersonalStateRefusal, type PersonalStateRequest } from "./message-progress";
import { EXCERPT_SOURCE_MAX_CODE_POINTS, messageExcerpt } from "./room-read";

// Personal saves (TASK-115, AC-24, `HM-R2`, `HM-R3`): a private pointer to a
// message. Each write is one conditional statement without Idempotency-Key,
// audit, receipt or outbox, so nobody else learns of it. Adding one needs a
// member of the message's room now; removing one is always the same success.
// A pointer outlives lost access, but the list and its count hold only what
// the actor may read now.

/** Cursor binding of the saved list (`api.pagination`). */
export const SAVED_MESSAGE_LIST_RESOURCE = "saved-messages";
export const SAVED_MESSAGE_LIST_SORT = "saved_at:desc,message_id:desc";

/** `actorId` is a member of the room of the row `"message"` now. */
function memberOfRoom(actorId: string): SQL {
  return visibilitySqlToDrizzle(
    roomAccessSql("member", { sql: "?", params: [actorId] }, { sql: `"message"."conversation_id"`, params: [] }, "actor"),
  );
}

/** The request takes no field: an empty body or `{}`. */
const parseSaveBody = (bodyText: string) =>
  parsePersonalStateBody(bodyText.trim() === "" ? "{}" : bodyText, messageSaveRequestSchema);

/** `PUT /api/v1/messages/:messageId/save`; a repeat keeps the time of the first save. */
export async function saveMessage(
  d1: D1Database,
  { actorId, targetId: messageId, bodyText }: PersonalStateRequest,
): Promise<MessageSaveResponse | PersonalStateRefusal> {
  const parsed = parseSaveBody(bodyText);
  if (!parsed.ok) {
    return parsed;
  }
  const [[saved]] = await readScopedRows<[{ message_id: string }[]]>(d1, [
    sql`INSERT INTO "message_save" ("actor_id", "message_id")
      SELECT ${actorId}, "message"."id" FROM "message" WHERE "message"."id" = ${messageId} AND ${memberOfRoom(actorId)}
      ON CONFLICT ("actor_id", "message_id") DO UPDATE SET "created_at" = "message_save"."created_at"
      RETURNING "message_id"`,
  ]);
  return saved === undefined ? { ok: false, code: "NOT_FOUND" } : { ok: true, saved: true };
}

/** `DELETE /api/v1/messages/:messageId/save`: the same answer whatever existed. */
export async function removeMessageSave(
  d1: D1Database,
  { actorId, targetId: messageId, bodyText }: PersonalStateRequest,
): Promise<MessageSaveResponse | PersonalStateRefusal> {
  const parsed = parseSaveBody(bodyText);
  if (!parsed.ok) {
    return parsed;
  }
  await readScopedRows<[never[]]>(d1, [
    sql`DELETE FROM "message_save" WHERE "actor_id" = ${actorId} AND "message_id" = ${messageId}`,
  ]);
  return { ok: true, saved: false };
}

interface SavedRow {
  message_id: string;
  saved_at: string;
  root_message_id: string | null;
  created_at: string;
  excerpt_source: string;
  sender_id: string;
  sender_name: string;
  room_id: string;
  room_kind: ConversationKind;
  room_name: string;
}

export interface SavedMessagePageInput {
  after: (CursorPosition & { sortValue: string }) | null;
  fetchLimit: number;
}

/** The page and the count, exposed so the plan test reads the exact SQL the route runs. */
export function savedMessagesSql(actorId: string, { after, fetchLimit }: SavedMessagePageInput): { page: SQL; count: SQL } {
  const readable = sql`FROM "message_save" AS "own" INNER JOIN "message" ON "message"."id" = "own"."message_id"`;
  const allowed = sql`"own"."actor_id" = ${actorId} AND ${memberOfRoom(actorId)}`;
  const keyset = after === null ? sql`` : sql`AND ("own"."created_at", "own"."message_id") < (${after.sortValue}, ${after.id})`;
  return {
    page: sql`SELECT "message"."id" AS "message_id", "own"."created_at" AS "saved_at", "message"."root_message_id", "message"."created_at",
        substr("message"."body", 1, ${EXCERPT_SOURCE_MAX_CODE_POINTS + 1}) AS "excerpt_source",
        "sender"."id" AS "sender_id", "sender"."name" AS "sender_name",
        "room"."id" AS "room_id", "room"."kind" AS "room_kind", COALESCE("room"."name", "room_project"."name") AS "room_name"
      ${readable}
      INNER JOIN "user" AS "sender" ON "sender"."id" = "message"."sender_user_id"
      INNER JOIN "conversation" AS "room" ON "room"."id" = "message"."conversation_id"
      LEFT JOIN "project" AS "room_project" ON "room_project"."id" = "room"."project_id"
      WHERE ${allowed} ${keyset}
      ORDER BY "own"."created_at" DESC, "own"."message_id" DESC LIMIT ${fetchLimit}`,
    count: sql`SELECT COUNT(*) AS "count" ${readable} WHERE ${allowed}`,
  };
}

/** `GET /api/v1/messages/saved`: up to `fetchLimit` saves, latest first, and the number of all of them. */
export async function listSavedMessages(
  d1: D1Database,
  actorId: string,
  input: SavedMessagePageInput,
): Promise<{ items: SavedMessage[]; count: number }> {
  const { page, count } = savedMessagesSql(actorId, input);
  const [rows, [total]] = await readScopedRows<[SavedRow[], { count: number }[]]>(d1, [page, count]);
  return {
    items: rows.map((row) => ({
      messageId: row.message_id,
      rootId: row.root_message_id,
      conversation: { id: row.room_id, kind: row.room_kind, name: row.room_name },
      sender: { id: row.sender_id, name: row.sender_name },
      excerpt: messageExcerpt(row.excerpt_source),
      createdAt: row.created_at,
      savedAt: row.saved_at,
    })),
    count: total?.count ?? 0,
  };
}
