import { normalizeName } from "@dotteam/shared/contracts/common";
import {
  MESSAGE_EXCERPT_MAX_CODE_POINTS,
  type ConversationKind,
  type MessageSearchItem,
} from "@dotteam/shared/contracts/conversations";
import { sql, type SQL } from "drizzle-orm";
import type { CursorPosition } from "../api/cursor";
import { readScopedRows } from "../coordination/scoped-statements";
import { roomAccessSql } from "../permissions/conversation-access-sql";
import { visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";

// Message search (TASK-119, `api.search`, AC-26, `HM-R3`): the items and the
// count of `GET /search?type=message`, two statements in one D1 batch. Each
// finds the rooms the actor is a member of now (`HM-R1`, so neither oversight
// nor a `dm`) and reads only their messages through the room index; an
// archived room stays in. The text is matched as in `search-read.ts`:
// `instr()` over the normalized column, never `LIKE` and no virtual table
// (DEC-032 (6)). The bound parameters do not grow with the number of rooms.

/** Cursor binding of message search (`api.pagination`); current access is decided by the statements. */
export const MESSAGE_SEARCH_RESOURCE = "message-search";
export const MESSAGE_SEARCH_SORT = "created_at:desc,id:desc";

/** Code points kept before the match in an excerpt. */
const EXCERPT_LEAD_CODE_POINTS = 60;
const ELLIPSIS = "…";

export interface MessageSearchInput {
  /** The normalized query. */
  q: string;
  after: (CursorPosition & { sortValue: string }) | null;
  fetchLimit: number;
}

/** The page and the count, exposed so the plan test reads the exact SQL the route runs. */
export function messageSearchSql(actorId: string, { q, after, fetchLimit }: MessageSearchInput): { page: SQL; count: SQL } {
  const member = visibilitySqlToDrizzle(
    roomAccessSql("member", { sql: "?", params: [actorId] }, { sql: `"room"."id"`, params: [] }, "actor"),
  );
  // `scoped_room` leads the read by the two scope indexes of the rooms and only narrows it; `member` decides.
  // `> ''` is every project discussion: SQLite takes no index for `IS NOT NULL` here.
  const rooms = sql`WITH "scoped_room" ("id") AS (
      SELECT "channel"."id" FROM "team_membership" AS "own" CROSS JOIN "conversation" AS "channel" ON "channel"."team_id" = "own"."team_id"
        WHERE "own"."user_id" = ${actorId}
      UNION ALL SELECT "discussion"."id" FROM "conversation" AS "discussion" WHERE "discussion"."project_id" > ''),
    "member_room" ("id") AS MATERIALIZED (SELECT "room"."id" FROM "scoped_room" AS "room" WHERE ${member})`;
  // `CROSS JOIN` keeps the rooms outside, so `message` is never read as a whole.
  const hits = sql`FROM "member_room" CROSS JOIN "message" AS "found" ON "found"."conversation_id" = "member_room"."id"
      WHERE instr("found"."body_normalized", ${q}) > 0`;
  const keyset = after === null ? sql`` : sql`AND ("found"."created_at", "found"."id") < (${after.sortValue}, ${after.id})`;
  // The page is cut before the bodies are read.
  return {
    page: sql`${rooms}, "hit" ("id") AS MATERIALIZED (SELECT "found"."id" ${hits} ${keyset}
        ORDER BY "found"."created_at" DESC, "found"."id" DESC LIMIT ${fetchLimit})
      SELECT "message"."id" AS "message_id", "message"."root_message_id", "message"."body", "message"."created_at",
        "sender"."id" AS "sender_id", "sender"."name" AS "sender_name",
        "room"."id" AS "room_id", "room"."kind" AS "room_kind", COALESCE("room"."name", "room_project"."name") AS "room_name"
      FROM "hit" CROSS JOIN "message" ON "message"."id" = "hit"."id"
      INNER JOIN "user" AS "sender" ON "sender"."id" = "message"."sender_user_id"
      INNER JOIN "conversation" AS "room" ON "room"."id" = "message"."conversation_id"
      LEFT JOIN "project" AS "room_project" ON "room_project"."id" = "room"."project_id"
      ORDER BY "message"."created_at" DESC, "message"."id" DESC`,
    count: sql`${rooms} SELECT COUNT(*) AS "count" ${hits}`,
  };
}

/**
 * At most `MESSAGE_EXCERPT_MAX_CODE_POINTS` of the message on one line, around
 * the first match of the normalized query `q`. Plain text as it was written:
 * the match is located by the length of the normalized text before it, because
 * NFKC and lowercase can change lengths.
 */
export function messageHitExcerpt(body: string, q: string): string {
  const line = [...body.replace(/\s+/g, " ").trim()];
  if (line.length <= MESSAGE_EXCERPT_MAX_CODE_POINTS) {
    return line.join("");
  }
  const text = line.join("");
  const key = normalizeName(text);
  const at = key.indexOf(q);
  // Bounds of the shortest start of the line that ends with the first matched character.
  let low = 1;
  let high = line.length;
  if (at >= 0 && key.length === text.length && key === text.toLowerCase()) {
    // Most texts: every character kept its place.
    low = high = [...key.slice(0, at)].length + 1;
  }
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (normalizeName(line.slice(0, middle).join("")).length > at) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  const start = low - 1 <= EXCERPT_LEAD_CODE_POINTS ? 0 : low - 1 - EXCERPT_LEAD_CODE_POINTS;
  const lead = start === 0 ? "" : ELLIPSIS;
  const room = MESSAGE_EXCERPT_MAX_CODE_POINTS - lead.length;
  const rest = line.slice(start);
  return rest.length <= room
    ? `${lead}${rest.join("")}`
    : `${lead}${rest.slice(0, room - ELLIPSIS.length).join("")}${ELLIPSIS}`;
}

interface MessageHitRow {
  message_id: string;
  root_message_id: string | null;
  body: string;
  created_at: string;
  sender_id: string;
  sender_name: string;
  room_id: string;
  room_kind: ConversationKind;
  room_name: string;
}

/** Up to `fetchLimit` matching messages, newest first, and the number of all of them. */
export async function searchMessages(
  d1: D1Database,
  actorId: string,
  input: MessageSearchInput,
): Promise<{ items: MessageSearchItem[]; count: number }> {
  const { page, count } = messageSearchSql(actorId, input);
  const [rows, [total]] = await readScopedRows<[MessageHitRow[], { count: number }[]]>(d1, [page, count]);
  return {
    items: rows.map((row) => ({
      kind: "message",
      messageId: row.message_id,
      rootId: row.root_message_id,
      conversation: { id: row.room_id, kind: row.room_kind, name: row.room_name },
      sender: { id: row.sender_id, name: row.sender_name },
      excerpt: messageHitExcerpt(row.body, input.q),
      createdAt: row.created_at,
    })),
    count: total?.count ?? 0,
  };
}
