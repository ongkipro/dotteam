import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  messageProgressRequestSchema,
  threadSubscriptionRequestSchema,
  type MessageProgressResponse,
  type ThreadSubscriptionChoice,
  type ThreadSubscriptionResponse,
} from "@dotteam/shared/contracts/conversations";
import { sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import { utcNowIsoSql } from "../../db/utc-timestamp";
import { readScopedRows } from "../coordination/scoped-statements";
import { roomAccessSql, type RoomAccess } from "../permissions/conversation-access-sql";
import { visibilitySqlToDrizzle, type RenderedVisibilitySql } from "../permissions/project-visibility-sql";
import { BODY_INVALID_MESSAGE } from "../projects/project-create";
import { fieldError, requestFieldErrors } from "../updates/update-request";

// A member's own state in a room (TASK-113, `api.messages`, AC-23, `HM-R1`,
// `HM-R2`): how far they read its top level, how far they read one thread, and
// their follow or mute of that thread. The three are separate, and separate
// from the Inbox. Each write is one conditional statement on personal rows,
// without Idempotency-Key, audit, receipt or outbox: it tests the room member
// rule and the message itself, so an `owner` under oversight moves nothing. It
// does not test whether the room is open. The second statement of the same
// batch, one transaction, only tells why the first one wrote nothing.

export type PersonalStateRefusal =
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "NOT_FOUND" | "FORBIDDEN" | "VERSION_CONFLICT" };

export interface PersonalStateRequest {
  actorId: string;
  /** The room of the path, or the root message of the thread. */
  targetId: string;
  /** Raw request body text. */
  bodyText: string;
}

/** The JSON body of a personal write, which has no `Idempotency-Key`. */
export function parsePersonalStateBody<Request>(
  bodyText: string,
  schema: z.ZodType<Request, unknown>,
): { ok: true; request: Request } | (PersonalStateRefusal & { code: "VALIDATION_FAILED" }) {
  let value: unknown;
  try {
    value = JSON.parse(bodyText) as unknown;
  } catch {
    return { ok: false, code: "VALIDATION_FAILED", fieldErrors: fieldError("body", BODY_INVALID_MESSAGE) };
  }
  const parsed = schema.safeParse(value);
  return parsed.success
    ? { ok: true, request: parsed.data }
    : { ok: false, code: "VALIDATION_FAILED", fieldErrors: requestFieldErrors(parsed.error) };
}

function actorAccess(access: RoomAccess, actorId: string, roomId: RenderedVisibilitySql): SQL {
  return visibilitySqlToDrizzle(roomAccessSql(access, { sql: "?", params: [actorId] }, roomId, "actor"));
}

const ROOT_ROOM = { sql: `"root"."conversation_id"`, params: [] };

/** `"root"` is the top-level message `rootId` of a room the actor is a member of now. */
function memberRoot(actorId: string, rootId: string): SQL {
  return sql`"root"."id" = ${rootId} AND "root"."root_message_id" IS NULL AND ${actorAccess("member", actorId, ROOT_ROOM)}`;
}

/** Moves the position of `table` forward or leaves the row as it is, whatever the order in which devices report. */
function moveForward(table: "conversation_read_state" | "thread_subscription"): SQL {
  const current = sql.raw(`"${table}"."last_read_sequence"`);
  return sql`DO UPDATE SET "last_read_sequence" = MAX(${current}, "excluded"."last_read_sequence"),
      "updated_at" = CASE WHEN "excluded"."last_read_sequence" > ${current} THEN ${utcNowIsoSql} ELSE ${sql.raw(`"${table}"."updated_at"`)} END
    RETURNING "last_read_sequence"`;
}

/** `POST /api/v1/conversations/:conversationId/read`: the room position, through a message of this room. */
export async function readRoomThrough(
  d1: D1Database,
  { actorId, targetId: roomId, bodyText }: PersonalStateRequest,
): Promise<MessageProgressResponse | PersonalStateRefusal> {
  const parsed = parsePersonalStateBody(bodyText, messageProgressRequestSchema);
  if (!parsed.ok) {
    return parsed;
  }
  const room = { sql: "?", params: [roomId] };
  const [[moved], [access]] = await readScopedRows<
    [{ last_read_sequence: number }[], { is_reader: number; is_member: number }[]]
  >(d1, [
    sql`INSERT INTO "conversation_read_state" ("actor_id", "conversation_id", "last_read_sequence")
      SELECT ${actorId}, "named"."conversation_id", "named"."sequence" FROM "message" AS "named"
      WHERE "named"."id" = ${parsed.request.messageId} AND "named"."conversation_id" = ${roomId}
        AND ${actorAccess("member", actorId, room)}
      ON CONFLICT ("actor_id", "conversation_id") ${moveForward("conversation_read_state")}`,
    sql`SELECT ${actorAccess("reader", actorId, room)} AS "is_reader", ${actorAccess("member", actorId, room)} AS "is_member"`,
  ]);
  if (moved !== undefined) {
    return { ok: true, lastReadSequence: moved.last_read_sequence };
  }
  // The room is in the path, so its reader who is no member gets the 403 of a send.
  return { ok: false, code: access?.is_reader === 1 && access.is_member !== 1 ? "FORBIDDEN" : "NOT_FOUND" };
}

/**
 * `POST /api/v1/messages/:rootId/read`: the thread position, through the root
 * or one of its replies. A new row has no choice and version 0, so reading a
 * thread is no follow.
 */
export async function readThreadThrough(
  d1: D1Database,
  { actorId, targetId: rootId, bodyText }: PersonalStateRequest,
): Promise<MessageProgressResponse | PersonalStateRefusal> {
  const parsed = parsePersonalStateBody(bodyText, messageProgressRequestSchema);
  if (!parsed.ok) {
    return parsed;
  }
  const [[moved]] = await readScopedRows<[{ last_read_sequence: number }[]]>(d1, [
    sql`INSERT INTO "thread_subscription" ("actor_id", "conversation_id", "root_id", "last_read_sequence")
      SELECT ${actorId}, "root"."conversation_id", "root"."id", "named"."sequence"
      FROM "message" AS "root" INNER JOIN "message" AS "named"
        ON "named"."id" = "root"."id" OR "named"."root_message_id" = "root"."id"
      WHERE "named"."id" = ${parsed.request.messageId} AND ${memberRoot(actorId, rootId)}
      ON CONFLICT ("actor_id", "root_id") ${moveForward("thread_subscription")}`,
  ]);
  return moved === undefined ? { ok: false, code: "NOT_FOUND" } : { ok: true, lastReadSequence: moved.last_read_sequence };
}

/**
 * `POST /api/v1/messages/:rootId/subscription`: follow or mute. `version`
 * counts the accepted choices only, and no row is version 0, so the first
 * choice sends 0 also after thread progress made the row.
 */
export async function chooseThreadSubscription(
  d1: D1Database,
  { actorId, targetId: rootId, bodyText }: PersonalStateRequest,
): Promise<ThreadSubscriptionResponse | PersonalStateRefusal> {
  const parsed = parsePersonalStateBody(bodyText, threadSubscriptionRequestSchema);
  if (!parsed.ok) {
    return parsed;
  }
  const { choice, expectedVersion } = parsed.request;
  const [[chosen], [root]] = await readScopedRows<
    [{ choice: ThreadSubscriptionChoice; version: number }[], { found: number }[]]
  >(d1, [
    sql`INSERT INTO "thread_subscription" ("actor_id", "conversation_id", "root_id", "choice", "version")
      SELECT ${actorId}, "root"."conversation_id", "root"."id", ${choice}, 1 FROM "message" AS "root"
      WHERE ${memberRoot(actorId, rootId)}
        AND ${expectedVersion} = COALESCE((SELECT "own"."version" FROM "thread_subscription" AS "own"
          WHERE "own"."actor_id" = ${actorId} AND "own"."root_id" = "root"."id"), 0)
      ON CONFLICT ("actor_id", "root_id") DO UPDATE SET "choice" = "excluded"."choice",
        "version" = "thread_subscription"."version" + 1, "updated_at" = ${utcNowIsoSql}
      RETURNING "choice", "version"`,
    sql`SELECT 1 AS "found" FROM "message" AS "root" WHERE ${memberRoot(actorId, rootId)}`,
  ]);
  if (chosen !== undefined) {
    return { ok: true, subscription: chosen };
  }
  return { ok: false, code: root === undefined ? "NOT_FOUND" : "VERSION_CONFLICT" };
}
