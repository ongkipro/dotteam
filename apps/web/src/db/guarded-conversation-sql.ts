import {
  CONVERSATION_RATE_LIMITS,
  type ConversationRateBucket,
} from "@dotteam/shared/contracts/conversations";
import { roomAccessSql } from "../lib/permissions/conversation-access-sql";
import { UTC_ISO_FORMAT_SQL_TEXT, UTC_ISO_NOW_SQL_TEXT } from "./utc-timestamp";

// TASK-188 fixed set-based statements of a new room or message (`HM-R4`,
// `HM-L1-04`): the rate-limit count, the notifications and the author's follow.
// A caller names the statement and gives no value; all text is fixed here and
// reads the stamped root row as `"root"`, so nothing is bound but the root's
// own gate, whatever the number of recipients.

/** One set-based insert that writes zero or more rows. */
export interface GuardedSetInsert {
  /** SQL expression per written column. */
  values: Readonly<Record<string, string>>;
  /** Joins of the rows the statement writes for; none writes one row for the root. */
  joins?: string;
  /** Extra filter next to the root gate. */
  where?: string;
  onConflict?: string;
}

/**
 * Start of the fixed window of `bucket` that holds the instant `at` (SQL), or
 * the start of the window `ahead` later. Windows are aligned to the epoch, so
 * a minute and an hour start on their own boundary.
 */
export function rateWindowSql(bucket: ConversationRateBucket, at: string, ahead: 0 | 1 = 0): string {
  const { windowSeconds } = CONVERSATION_RATE_LIMITS[bucket];
  return `strftime(${UTC_ISO_FORMAT_SQL_TEXT}, (CAST(strftime('%s', ${at}) AS INTEGER) / ${windowSeconds} + ${ahead}) * ${windowSeconds}, 'unixepoch')`;
}

/**
 * Counts the written root in its window. `created_at` is stamped by the root
 * INSERT, the statement that also tested `conversation_rate_open`, so both use
 * the same window even when the clock passes its end in between.
 */
function rateCount(bucket: ConversationRateBucket, actor: string, scope: string, where?: string): GuardedSetInsert {
  return {
    values: {
      bucket_kind: `'${bucket}'`,
      actor_id: actor,
      scope_id: scope,
      window_start: rateWindowSql(bucket, `"root"."created_at"`),
      request_count: "1",
      expires_at: rateWindowSql(bucket, `"root"."created_at"`, 1),
    },
    where,
    onConflict: `("bucket_kind", "actor_id", "scope_id", "window_start") DO UPDATE SET "request_count" = "request_count" + 1`,
  };
}

/** One send of the author in this room. */
export const COUNT_MESSAGE_SEND = rateCount("message_send", `"root"."sender_user_id"`, `"root"."conversation_id"`);

/** One new team channel of its creator, over all teams; a project discussion counts nothing. */
export const COUNT_TEAM_ROOM = rateCount(
  "team_room_create",
  `"root"."created_by_user_id"`,
  `"root"."created_by_user_id"`,
  `"root"."kind" = 'team'`,
);

/**
 * One row per recipient: the people mentioned in the message, and for a reply
 * the followers of its root. A mention wins over a reply, a mute stops only
 * replies, and only a current room member other than the sender gets a row.
 * The key names the message alone, so no person gets a second row for it.
 */
export const NOTIFY_MESSAGE_RECIPIENTS: GuardedSetInsert = {
  values: {
    id: "lower(hex(randomblob(16)))",
    recipient_user_id: `"recipient"."user_id"`,
    kind: `CASE WHEN "mentioned"."user_id" IS NULL THEN 'message_replied' ELSE 'message_mentioned' END`,
    action_required: "0",
    conversation_id: `"root"."conversation_id"`,
    message_id: `"root"."id"`,
    actor_user_id: `"root"."sender_user_id"`,
    source_version: `"root"."version"`,
    dedup_key: `'message:' || "root"."id"`,
  },
  joins: `INNER JOIN "member" AS "recipient" ON "recipient"."user_id" <> "root"."sender_user_id"
    LEFT JOIN "message_mention" AS "mentioned"
      ON "mentioned"."message_id" = "root"."id" AND "mentioned"."user_id" = "recipient"."user_id"
    LEFT JOIN "thread_subscription" AS "follower"
      ON "follower"."root_id" = "root"."root_message_id" AND "follower"."actor_id" = "recipient"."user_id"
        AND "follower"."choice" = 'follow'`,
  where: `("mentioned"."user_id" IS NOT NULL OR "follower"."actor_id" IS NOT NULL)
    AND ${
      roomAccessSql(
        "member",
        { sql: `"recipient"."user_id"`, params: [] },
        { sql: `"root"."conversation_id"`, params: [] },
        "notified",
      ).sql
    }`,
};

/**
 * The author follows the thread of the post or reply. An existing follow or
 * mute stays; a row that holds only progress is no choice and becomes a follow.
 */
export const FOLLOW_OWN_THREAD: GuardedSetInsert = {
  values: {
    actor_id: `"root"."sender_user_id"`,
    conversation_id: `"root"."conversation_id"`,
    root_id: `COALESCE("root"."root_message_id", "root"."id")`,
    choice: "'follow'",
    version: "1",
  },
  onConflict: `("actor_id", "root_id") DO UPDATE
    SET "choice" = 'follow', "version" = "version" + 1, "updated_at" = ${UTC_ISO_NOW_SQL_TEXT}
    WHERE "choice" IS NULL`,
};
