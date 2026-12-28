import type {
  ConversationFlag,
  Message,
  MessageHistoryQuery,
  MessageHistoryResponse,
  ThreadSubscriptionChoice,
} from "@dotteam/shared/contracts/conversations";
import { sql, type SQL } from "drizzle-orm";
import { toUtcIsoSecond } from "../../db/auth-schema";
import { readScopedRows } from "../coordination/scoped-statements";
import { roomAccessSql, type RoomAccess } from "../permissions/conversation-access-sql";
import { activeMemberSeesProjectSql, visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";

// Room history and thread reads (TASK-112, `HM-R3`, DEC-036). One read is one
// D1 `batch()`, a single transaction: for an `owner` the conditional oversight
// record, then the access probe, then the messages. Each statement decides
// access again from current rows: the actor is a room member, or the active
// `owner` whose oversight of this room is recorded for this clock hour. So a
// message never leaves without a member or its audit row; a failed insert
// fails the batch, and the caller answers `503`. Task chips and the actor's own
// saves (TASK-115) are for room members only, so oversight shows neither.

/** Audited once per `owner`, room and UTC clock hour; identifiers only. */
export const OVERSIGHT_READ_ACTION = "conversation.oversight_read";

export interface MessageHistoryRead {
  actorId: string;
  /** Role at the start of the request. It only decides whether the oversight statement is sent, never access. */
  actorIsOwner: boolean;
  conversationId: string;
  query: MessageHistoryQuery;
  /** Features that are on: `taskLinking` adds the task chips, `saves` the actor's saves. Absent means off. */
  flags?: ReadonlySet<ConversationFlag>;
  /** One instant for all statements, so a batch cannot pass the end of its hour. */
  nowMs: number;
}

/** How many messages a window takes on each side of its anchor; `around` counts the anchor as older. */
interface MessageWindow {
  anchorId: string | null;
  older: number;
  newer: number;
}

function windowOf({ before, after, around, limit }: MessageHistoryQuery): MessageWindow {
  if (after !== undefined) {
    return { anchorId: after, older: 0, newer: limit };
  }
  if (around !== undefined) {
    const newer = Math.floor(limit / 2);
    return { anchorId: around, older: limit - newer, newer };
  }
  return { anchorId: before ?? null, older: limit, newer: 0 };
}

/** The row `alias` is in the read list: the top level of the room, or the replies of one root. */
function listedIn({ conversationId, query }: MessageHistoryRead, alias: string): SQL {
  const row = sql.raw(`"${alias}"`);
  const parent = query.rootId === undefined ? sql`IS NULL` : sql`= ${query.rootId}`;
  return sql`${row}."conversation_id" = ${conversationId} AND ${row}."root_message_id" ${parent}`;
}

/** The named root is a root of this room, and the window message is in the read list. */
function targetExists(read: MessageHistoryRead, { anchorId }: MessageWindow): SQL {
  const { conversationId, query } = read;
  const root =
    query.rootId === undefined
      ? sql`1 = 1`
      : sql`EXISTS (SELECT 1 FROM "message" AS "root" WHERE "root"."id" = ${query.rootId}
          AND "root"."conversation_id" = ${conversationId} AND "root"."root_message_id" IS NULL)`;
  const anchor =
    anchorId === null
      ? sql`1 = 1`
      : sql`EXISTS (SELECT 1 FROM "message" AS "anchor" WHERE "anchor"."id" = ${anchorId} AND ${listedIn(read, "anchor")})`;
  return sql`${root} AND ${anchor}`;
}

function actorAccess({ actorId, conversationId }: MessageHistoryRead, access: RoomAccess): SQL {
  return visibilitySqlToDrizzle(
    roomAccessSql(access, { sql: "?", params: [actorId] }, { sql: "?", params: [conversationId] }, "actor"),
  );
}

/** This actor's oversight of this room is recorded in the clock hour of `nowMs`. */
function oversightRecorded({ actorId, conversationId, nowMs }: MessageHistoryRead): SQL {
  const hour = toUtcIsoSecond(new Date(nowMs)).slice(0, "YYYY-MM-DDTHH".length);
  return sql`EXISTS (SELECT 1 FROM "audit_event" AS "oversight"
    WHERE "oversight"."resource_type" = 'conversation' AND "oversight"."resource_id" = ${conversationId}
      AND "oversight"."actor_id" = ${actorId} AND "oversight"."action" = ${OVERSIGHT_READ_ACTION}
      AND "oversight"."occurred_at" BETWEEN ${`${hour}:00:00Z`} AND ${`${hour}:59:59Z`})`;
}

/** Only the active `owner` is a reader without being a member (`HM-R1`). */
function oversightInsert(read: MessageHistoryRead, target: SQL): SQL {
  return sql`INSERT INTO "audit_event"
      ("id", "actor_id", "transport", "action", "resource_type", "resource_id", "resource_version", "mutation_id", "payload_json", "occurred_at")
    SELECT ${crypto.randomUUID()}, ${read.actorId}, 'web', ${OVERSIGHT_READ_ACTION}, 'conversation', "room"."id", "room"."version",
      ${crypto.randomUUID()}, '{}', ${toUtcIsoSecond(new Date(read.nowMs))}
    FROM "conversation" AS "room"
    WHERE "room"."id" = ${read.conversationId} AND ${actorAccess(read, "reader")} AND NOT ${actorAccess(read, "member")}
      AND ${target} AND NOT ${oversightRecorded(read)}`;
}

interface ProbeRow {
  is_member: number;
  anchor_sequence: number | null;
  oldest_sequence: number | null;
  newest_id: string | null;
  newest_sequence: number | null;
  choice: ThreadSubscriptionChoice | null;
  subscription_version: number | null;
  unread_replies: number;
}

interface MessageRow {
  id: string;
  sequence: number;
  root_message_id: string | null;
  body: string;
  created_at: string;
  sender_id: string;
  sender_name: string;
  mentions_json: string;
  reply_count: number;
  tasks_json: string;
  is_saved: number;
}

/** The tasks made from the row `"message"` that a member of the room sees now, oldest first. */
function taskChips(read: MessageHistoryRead): SQL {
  if (read.flags?.has("taskLinking") !== true) {
    return sql`'[]'`;
  }
  const seesTask = visibilitySqlToDrizzle(
    activeMemberSeesProjectSql({ sql: "?", params: [read.actorId] }, { sql: `"linked"."project_id"`, params: [] }, "chip"),
  );
  return sql`(SELECT json_group_array(json_object('id', "linked"."id", 'title', "linked"."title", 'status', "linked"."status")
        ORDER BY "linked"."created_at", "linked"."id")
      FROM "message_task_source" AS "link" INNER JOIN "task" AS "linked" ON "linked"."id" = "link"."task_id"
      WHERE "link"."message_id" = "message"."id" AND ${actorAccess(read, "member")} AND ${seesTask})`;
}

/** A member of the room saved the row `"message"`. */
function savedByActor(read: MessageHistoryRead): SQL {
  if (read.flags?.has("saves") !== true) {
    return sql`0`;
  }
  return sql`(EXISTS (SELECT 1 FROM "message_save" AS "own" WHERE "own"."actor_id" = ${read.actorId} AND "own"."message_id" = "message"."id")
        AND ${actorAccess(read, "member")})`;
}

/** The unread replies of the read thread, by the rule of `unreadColumns` in `room-read.ts` for the whole room. */
function unreadReplies(read: MessageHistoryRead): SQL {
  if (read.query.rootId === undefined) {
    return sql`0`;
  }
  return sql`(SELECT COUNT(*) FROM "message" AS "unseen"
          WHERE ${listedIn(read, "unseen")} AND "subscription"."choice" = 'follow'
            AND "unseen"."sequence" > "subscription"."last_read_sequence" AND "unseen"."sender_user_id" <> ${read.actorId})`;
}

/** The statements of one read in batch order; exposed so the plan test reads the exact SQL the route runs. */
export function messageHistorySql(read: MessageHistoryRead): { oversight: SQL | null; probe: SQL; messages: SQL } {
  const window = windowOf(read.query);
  const target = targetExists(read, window);
  const readable = sql`(${actorAccess(read, "member")} OR (${actorAccess(read, "reader")} AND ${oversightRecorded(read)})) AND ${target}`;
  const anchorSequence = sql`(SELECT "sequence" FROM "message" WHERE "id" = ${window.anchorId})`;

  const picked: SQL[] = [];
  if (read.query.rootId !== undefined) {
    picked.push(sql`SELECT ${read.query.rootId} AS "id"`);
  }
  if (window.older > 0) {
    const bound =
      window.anchorId === null
        ? sql``
        : sql`AND "older"."sequence" ${sql.raw(read.query.around === undefined ? "<" : "<=")} ${anchorSequence}`;
    picked.push(sql`SELECT * FROM (SELECT "older"."id" FROM "message" AS "older"
      WHERE ${listedIn(read, "older")} ${bound} ORDER BY "older"."sequence" DESC LIMIT ${window.older})`);
  }
  if (window.newer > 0) {
    picked.push(sql`SELECT * FROM (SELECT "newer"."id" FROM "message" AS "newer"
      WHERE ${listedIn(read, "newer")} AND "newer"."sequence" > ${anchorSequence}
      ORDER BY "newer"."sequence" LIMIT ${window.newer})`);
  }

  return {
    oversight: read.actorIsOwner ? oversightInsert(read, target) : null,
    probe: sql`SELECT ${actorAccess(read, "member")} AS "is_member", ${anchorSequence} AS "anchor_sequence",
        (SELECT MIN("first"."sequence") FROM "message" AS "first" WHERE ${listedIn(read, "first")}) AS "oldest_sequence",
        "newest"."id" AS "newest_id", "newest"."sequence" AS "newest_sequence",
        "subscription"."choice", "subscription"."version" AS "subscription_version", ${unreadReplies(read)} AS "unread_replies"
      FROM (SELECT 1) AS "probe"
      LEFT JOIN "message" AS "newest" ON "newest"."id" = (SELECT "last"."id" FROM "message" AS "last"
        WHERE ${listedIn(read, "last")} ORDER BY "last"."sequence" DESC LIMIT 1)
      LEFT JOIN "thread_subscription" AS "subscription"
        ON "subscription"."actor_id" = ${read.actorId} AND "subscription"."root_id" = ${read.query.rootId ?? null}
      WHERE ${readable}`,
    messages: sql`WITH "picked" ("id") AS (${sql.join(picked, sql` UNION ALL `)})
      SELECT "message"."id", "message"."sequence", "message"."root_message_id", "message"."body", "message"."created_at",
        "sender"."id" AS "sender_id", "sender"."name" AS "sender_name",
        (SELECT json_group_array(json_object('id', "named"."id", 'name', "named"."name") ORDER BY "named"."name", "named"."id")
          FROM "message_mention" AS "mention" INNER JOIN "user" AS "named" ON "named"."id" = "mention"."user_id"
          WHERE "mention"."message_id" = "message"."id") AS "mentions_json",
        (SELECT COUNT(*) FROM "message" AS "reply" WHERE "reply"."conversation_id" = "message"."conversation_id"
          AND "reply"."root_message_id" = "message"."id") AS "reply_count",
        ${taskChips(read)} AS "tasks_json", ${savedByActor(read)} AS "is_saved"
      FROM "picked" INNER JOIN "message" ON "message"."id" = "picked"."id"
      INNER JOIN "user" AS "sender" ON "sender"."id" = "message"."sender_user_id"
      WHERE ${readable} ORDER BY "message"."sequence"`,
  };
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    sequence: row.sequence,
    rootId: row.root_message_id,
    sender: { id: row.sender_id, name: row.sender_name },
    text: row.body,
    mentions: JSON.parse(row.mentions_json) as Message["mentions"],
    createdAt: row.created_at,
    replyCount: row.root_message_id === null ? row.reply_count : null,
    tasks: JSON.parse(row.tasks_json) as Message["tasks"],
    saved: row.is_saved === 1,
  };
}

/** One window of a room or thread; `null` when the room, root or window message is absent or not readable. */
export async function readMessageHistory(
  d1: D1Database,
  read: MessageHistoryRead,
): Promise<MessageHistoryResponse | null> {
  const { oversight, probe, messages } = messageHistorySql(read);
  const statements = oversight === null ? [probe, messages] : [oversight, probe, messages];
  const results = await readScopedRows<unknown[][]>(d1, statements);
  const [access] = results.at(-2) as ProbeRow[];
  if (access === undefined) {
    return null;
  }
  const picked = results.at(-1) as MessageRow[];
  const { rootId } = read.query;
  const root = picked.find(({ id }) => id === rootId);
  const items = picked.filter(({ id }) => id !== rootId).map(toMessage);
  const { newest_id: newestId, newest_sequence: newestSequence, oldest_sequence: oldestSequence } = access;

  // A cursor exists only where the list goes on. An empty window continues from its anchor.
  const { anchorId } = windowOf(read.query);
  const anchor = anchorId === null || access.anchor_sequence === null ? null : { id: anchorId, sequence: access.anchor_sequence };
  const first = items[0] ?? anchor;
  const last = items.at(-1) ?? anchor;
  return {
    ok: true,
    items,
    olderCursor: first !== null && first.sequence !== oldestSequence ? first.id : null,
    newerCursor: last !== null && last.sequence !== newestSequence ? last.id : null,
    highWater: newestId === null || newestSequence === null ? null : { messageId: newestId, sequence: newestSequence },
    thread:
      root === undefined
        ? null
        : {
            root: toMessage(root),
            subscription:
              access.is_member === 1 ? { choice: access.choice, version: access.subscription_version ?? 0 } : null,
            unreadReplies: access.is_member === 1 ? access.unread_replies : null,
          },
  };
}
