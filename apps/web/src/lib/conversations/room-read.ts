import {
  CONVERSATION_READ_ONLY_REASONS,
  MESSAGE_EXCERPT_MAX_CODE_POINTS,
  type ConversationDetail,
  type ConversationListItem,
  type ConversationListQuery,
} from "@dotteam/shared/contracts/conversations";
import { sql, type SQL } from "drizzle-orm";
import type { CursorPosition } from "../api/cursor";
import { readScopedRows } from "../coordination/scoped-statements";
import { roomAccessSql, writableRoomSql, type RoomAccess } from "../permissions/conversation-access-sql";
import { visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";

// Room list and room detail (TASK-112, `HM-R1`, `HM-R3`, DEC-036). Who reads a
// room is decided inside each statement from current rows, never from a scope
// loaded earlier. A newest message is joined only for a room member, so the
// `owner` under oversight gets neither a preview nor an order that tells of
// activity, and these reads are not recorded.

/** Cursor binding of the room list (`api.pagination`). */
export const CONVERSATION_LIST_RESOURCE = "conversations";
export const CONVERSATION_LIST_SORT = "activity_at:desc,id:desc";

const ROOM_ID = { sql: `"room"."id"`, params: [] };

/** `actorId` has `access` to the row `"room"` of the statement. */
function actorAccess(access: RoomAccess, actorId: string): SQL {
  return visibilitySqlToDrizzle(roomAccessSql(access, { sql: "?", params: [actorId] }, ROOM_ID, "actor"));
}

/** The columns `roomOf` reads, over `ROOM_JOINS`. */
function roomColumns(actorId: string): SQL {
  return sql`"room"."id", "room"."kind", COALESCE("room"."name", "room_project"."name") AS "name",
    "room_team"."id" AS "team_id", "room_team"."name" AS "team_name",
    "room_project"."id" AS "project_id", "room_project"."name" AS "project_name",
    ${actorAccess("member", actorId)} AS "is_member", ${sql.raw(writableRoomSql("room"))} AS "is_open"`;
}
const ROOM_JOINS = sql.raw(`LEFT JOIN "team" AS "room_team" ON "room_team"."id" = "room"."team_id"
    LEFT JOIN "project" AS "room_project" ON "room_project"."id" = "room"."project_id"`);

interface RoomRow {
  id: string;
  kind: "team" | "project";
  name: string;
  team_id: string | null;
  team_name: string | null;
  project_id: string | null;
  project_name: string | null;
  is_member: number;
  is_open: number;
}

/** The fields the list and the detail share. */
function roomOf(row: RoomRow) {
  const { id, name } = row;
  // The scope CHECKs of the table give a room its team or its project.
  if (row.kind === "team") {
    return {
      id,
      name,
      kind: "team" as const,
      team: { id: row.team_id ?? "", name: row.team_name ?? "" },
      readOnlyReason: row.is_open === 1 ? null : CONVERSATION_READ_ONLY_REASONS.archived,
    };
  }
  return {
    id,
    name,
    kind: "project" as const,
    project: { id: row.project_id ?? "", name: row.project_name ?? "" },
    access: "member" as const,
    readOnlyReason: row.is_open === 1 ? null : CONVERSATION_READ_ONLY_REASONS.projectClosed,
  };
}

interface RoomListRow extends RoomRow {
  activity_at: string;
  sender_id: string | null;
  sender_name: string | null;
  excerpt_source: string | null;
  message_at: string | null;
}

/**
 * How much of a body the list reads for its excerpt: more than an excerpt
 * holds, because repeated whitespace is collapsed before the cut. A body that
 * goes on after it always ends in "…".
 */
const EXCERPT_SOURCE_MAX_CODE_POINTS = 5 * MESSAGE_EXCERPT_MAX_CODE_POINTS;

/**
 * The start of a message on one line, at most `MESSAGE_EXCERPT_MAX_CODE_POINTS`.
 * `text` is the body, or its first `EXCERPT_SOURCE_MAX_CODE_POINTS` and one more.
 */
export function messageExcerpt(text: string): string {
  const source = [...text];
  const read = source.slice(0, EXCERPT_SOURCE_MAX_CODE_POINTS);
  const line = [...read.join("").replace(/\s+/g, " ").trim()];
  const cut = source.length > read.length || line.length > MESSAGE_EXCERPT_MAX_CODE_POINTS;
  return cut ? `${line.slice(0, MESSAGE_EXCERPT_MAX_CODE_POINTS - 1).join("")}…` : line.join("");
}

function toListItem(row: RoomListRow): ConversationListItem {
  const room = roomOf(row);
  if (row.is_member !== 1 && room.kind === "team") {
    return { ...room, access: "oversight", preview: null, unread: null };
  }
  const preview =
    row.sender_id === null || row.message_at === null
      ? null
      : {
          sender: { id: row.sender_id, name: row.sender_name ?? "" },
          excerpt: messageExcerpt(row.excerpt_source ?? ""),
          createdAt: row.message_at,
        };
  // `unread` stays null, "no count available", until TASK-113 counts from the read progress.
  return room.kind === "team"
    ? { ...room, access: "member", preview, unread: null }
    : { ...room, preview, unread: null };
}

export interface ConversationPageInput {
  query: ConversationListQuery;
  after: (CursorPosition & { sortValue: string }) | null;
  fetchLimit: number;
}

/** The page statement, exposed so the plan test reads the exact SQL the route runs. */
export function conversationPageSql(actorId: string, { query, after, fetchLimit }: ConversationPageInput): SQL {
  const conditions = [actorAccess("reader", actorId)];
  if (query.teamId !== undefined) {
    conditions.push(sql`"room"."team_id" = ${query.teamId}`);
  }
  if (query.projectId !== undefined) {
    conditions.push(sql`"room"."project_id" = ${query.projectId}`);
  }
  const keyset =
    after === null
      ? sql``
      : sql`WHERE ("listed"."activity_at", "listed"."id") < (${after.sortValue}, ${after.id})`;
  return sql`SELECT * FROM (
    SELECT "readable".*, COALESCE("newest"."created_at", "readable"."room_created_at") AS "activity_at",
      "sender"."id" AS "sender_id", "sender"."name" AS "sender_name",
      substr("newest"."body", 1, ${EXCERPT_SOURCE_MAX_CODE_POINTS + 1}) AS "excerpt_source",
      "newest"."created_at" AS "message_at"
    FROM (SELECT ${roomColumns(actorId)}, "room"."created_at" AS "room_created_at"
      FROM "conversation" AS "room" ${ROOM_JOINS}
      WHERE ${sql.join(conditions, sql` AND `)}) AS "readable"
    LEFT JOIN "message" AS "newest" ON "readable"."is_member" = 1 AND "newest"."id" = (
      SELECT "top"."id" FROM "message" AS "top"
      WHERE "top"."conversation_id" = "readable"."id" AND "top"."root_message_id" IS NULL
      ORDER BY "top"."sequence" DESC LIMIT 1)
    LEFT JOIN "user" AS "sender" ON "sender"."id" = "newest"."sender_user_id"
  ) AS "listed" ${keyset}
  ORDER BY "listed"."activity_at" DESC, "listed"."id" DESC LIMIT ${fetchLimit}`;
}

export interface ListedConversation {
  item: ConversationListItem;
  position: CursorPosition;
}

/** Up to `fetchLimit` rooms the actor reads now, latest activity first. */
export async function listConversations(
  d1: D1Database,
  actorId: string,
  input: ConversationPageInput,
): Promise<ListedConversation[]> {
  const [rows] = await readScopedRows<[RoomListRow[]]>(d1, [conversationPageSql(actorId, input)]);
  return rows.map((row) => ({ item: toListItem(row), position: { sortValue: row.activity_at, id: row.id } }));
}

interface RoomDetailRow extends RoomRow {
  version: number;
  is_administrator: number;
}

/** One room with its members and the actor's actions; `null` when it is absent or not readable. */
export async function readConversation(
  d1: D1Database,
  actorId: string,
  conversationId: string,
): Promise<ConversationDetail | null> {
  const readable = sql`"room"."id" = ${conversationId} AND ${actorAccess("reader", actorId)}`;
  const isMember = visibilitySqlToDrizzle(
    roomAccessSql("member", { sql: `"person"."id"`, params: [] }, ROOM_ID, "listed"),
  );
  const [rooms, members] = await readScopedRows<[RoomDetailRow[], { id: string; name: string }[]]>(d1, [
    sql`SELECT ${roomColumns(actorId)}, "room"."version", ${actorAccess("administrator", actorId)} AS "is_administrator"
      FROM "conversation" AS "room" ${ROOM_JOINS} WHERE ${readable}`,
    sql`SELECT "person"."id", "person"."name" FROM "conversation" AS "room" CROSS JOIN "user" AS "person"
      WHERE ${readable} AND ${isMember} ORDER BY "person"."name", "person"."id"`,
  ]);
  const [row] = rooms;
  if (row === undefined) {
    return null;
  }
  const room = roomOf(row);
  const detail = { version: row.version, members };
  const open = row.is_open === 1;
  const post = open && row.is_member === 1;
  if (room.kind === "project") {
    return { ...room, ...detail, allowedActions: { post, rename: false, archive: false } };
  }
  const administer = open && row.is_administrator === 1;
  return {
    ...room,
    ...detail,
    access: row.is_member === 1 ? "member" : "oversight",
    allowedActions: { post, rename: administer, archive: administer },
  };
}
