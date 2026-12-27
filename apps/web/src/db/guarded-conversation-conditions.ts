import {
  CONVERSATION_RATE_LIMITS,
  taskAudienceSnapshotSchema,
  type ConversationRateBucket,
  type TaskAudienceSnapshot,
} from "@dotteam/shared/contracts/conversations";
import {
  ROOM_LEADER_ROLES,
  openProjectSql,
  roomAccessSql,
  sqlWords,
  writableRoomSql,
} from "../lib/permissions/conversation-access-sql";
import { activeMemberSeesProjectSql } from "../lib/permissions/project-visibility-sql";
import type { GuardedFieldError, GuardedResourceTable } from "./guarded-columns";
import { rateWindowSql } from "./guarded-conversation-sql";
import type { GuardedConditionSubject, GuardedRootConditionShape, RenderedRootCondition } from "./guarded-root-conditions";

// TASK-188 root conditions of Hybrid Messages (DEC-033, DEC-036, DEC-039):
// writes of a `conversation` or `message`, and a task created from a message.
// The room is the one the guard writes to: a new message's `conversation_id`
// or the updated room, never a caller field. No condition holds for a `dm`
// room, also not one that is about something else, such as the rate limit.

/**
 * Steps 4 and 5 of `HM-R2`, in the order they are reported: before the stored
 * receipt (step 6), a stale version and every other condition. The last one
 * follows the authority over a team, so only the `owner`, who administers any
 * team, learns that a team does not exist.
 */
export const CONVERSATION_ACCESS_CONDITION_KINDS = [
  "conversation_readable",
  "conversation_project_visible",
  "message_source_member",
  "conversation_member",
  "conversation_administrable",
  "conversation_team_administrable",
  "conversation_project_leader",
  "conversation_team_exists",
] as const;

/** Step 7 of `HM-R2` after `expectedVersion`, in the order they are reported. */
export const CONVERSATION_STATE_CONDITION_KINDS = [
  "conversation_writable",
  "conversation_project_open",
  "message_reply_root",
  "mentioned_users_in_conversation",
  "conversation_rate_open",
  "task_audience_unchanged",
] as const;

export const CONVERSATION_CONDITION_KINDS = [
  ...CONVERSATION_ACCESS_CONDITION_KINDS,
  ...CONVERSATION_STATE_CONDITION_KINDS,
] as const;
export type ConversationConditionKind = (typeof CONVERSATION_CONDITION_KINDS)[number];

/** The number is the answer `HM-R2` gives when the condition does not hold. */
export type ConversationRootCondition =
  /** 404: the actor is a reader of the written room (`HM-R1`). */
  | { kind: "conversation_readable" }
  /** 403: the actor is a member of the room, so an `owner` outside the team cannot post (DEC-036). */
  | { kind: "conversation_member" }
  /** 403: the actor administers the updated room. */
  | { kind: "conversation_administrable" }
  /** 403: the actor may administer the rooms of the new channel's team; false for an unknown team, except for the `owner`. */
  | { kind: "conversation_team_administrable" }
  /** 404: the new channel's team exists. */
  | { kind: "conversation_team_exists" }
  /** 404: the actor sees the new discussion's project. */
  | { kind: "conversation_project_visible" }
  /** 403: the actor is the `owner`, a Director or a CTO who sees that project. */
  | { kind: "conversation_project_leader" }
  /** 422: that project is neither closed nor archived. */
  | { kind: "conversation_project_open" }
  /** 422: the channel is not archived, or the discussion's project is open. */
  | { kind: "conversation_writable" }
  /** 404: `root_message_id` is NULL or names a top-level message of this room. */
  | { kind: "message_reply_root" }
  /** 422: every listed person is a room member. */
  | { kind: "mentioned_users_in_conversation"; userIds: readonly string[] }
  /** 429: the actor's window of sends in this room, or of new team channels, has room (`CONVERSATION_RATE_LIMITS`). */
  | { kind: "conversation_rate_open" }
  /** 404: the message a task is created from is in a room the actor is a member of. */
  | { kind: "message_source_member"; messageId: string }
  /** 409: the task's project, the source room and both groups of people are what the confirmed revision covered (`HM-L1-03`). */
  | { kind: "task_audience_unchanged"; messageId: string; snapshot: TaskAudienceSnapshot };

/** Per write shape, the resource tables that may carry each condition. */
export const CONVERSATION_CONDITION_TARGETS: Readonly<
  Record<ConversationConditionKind, Partial<Record<GuardedRootConditionShape, readonly GuardedResourceTable[]>>>
> = {
  conversation_readable: { create: ["message"], update: ["conversation"] },
  conversation_member: { create: ["message"] },
  conversation_administrable: { update: ["conversation"] },
  conversation_writable: { create: ["message"], update: ["conversation"] },
  message_reply_root: { create: ["message"] },
  mentioned_users_in_conversation: { create: ["message"] },
  conversation_rate_open: { create: ["message", "conversation"] },
  conversation_team_administrable: { create: ["conversation"] },
  conversation_team_exists: { create: ["conversation"] },
  conversation_project_visible: { create: ["conversation"] },
  conversation_project_leader: { create: ["conversation"] },
  conversation_project_open: { create: ["conversation"] },
  message_source_member: { create: ["task"] },
  task_audience_unchanged: { create: ["task"] },
};

export const CONVERSATION_CONDITION_KEYS: Readonly<Record<ConversationConditionKind, readonly string[]>> = {
  conversation_readable: ["kind"],
  conversation_member: ["kind"],
  conversation_administrable: ["kind"],
  conversation_writable: ["kind"],
  message_reply_root: ["kind"],
  mentioned_users_in_conversation: ["kind", "userIds"],
  conversation_rate_open: ["kind"],
  conversation_team_administrable: ["kind"],
  conversation_team_exists: ["kind"],
  conversation_project_visible: ["kind"],
  conversation_project_leader: ["kind"],
  conversation_project_open: ["kind"],
  message_source_member: ["kind", "messageId"],
  task_audience_unchanged: ["kind", "messageId", "snapshot"],
};

export function isConversationCondition(condition: { kind: string }): condition is ConversationRootCondition {
  return (CONVERSATION_CONDITION_KINDS as readonly string[]).includes(condition.kind);
}

/** Steps 4 and 5 of `HM-R2`, which are reported before a stored receipt. */
export function isConversationAccessKind(kind: string): boolean {
  return (CONVERSATION_ACCESS_CONDITION_KINDS as readonly string[]).includes(kind);
}

/** Field errors of `task_audience_unchanged.snapshot`, by the shared contract that also builds the revision. */
export function validateTaskAudience(value: unknown, field: string): GuardedFieldError[] {
  const parsed = taskAudienceSnapshotSchema.safeParse(value);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => ({ field: [field, ...issue.path].join("."), message: issue.message }));
}

/** What a create about another kind of room renders: it never holds. */
const NEVER: RenderedRootCondition = { sql: "(0 = 1)", params: [] };

function textValue(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

const bound = (value: string | null) => ({ sql: "?", params: [value] });

function createValues(subject: GuardedConditionSubject, table: GuardedResourceTable): Readonly<Record<string, unknown>> {
  if (subject.table !== table || !("createValues" in subject)) {
    throw new TypeError(`this condition needs the values of a ${table} create`);
  }
  return subject.createValues;
}

/** The room a message is written to, or the updated room. */
function writtenRoom(subject: GuardedConditionSubject): string | null {
  if (subject.table === "conversation" && "rowId" in subject) {
    return subject.rowId;
  }
  return textValue(createValues(subject, "message").conversation_id);
}

/** `predicate` over the room `roomId` as `"gate_room"`; an absent or `dm` room never holds. */
function roomGate(roomId: string | null, predicate: string, params: (string | null)[] = []): RenderedRootCondition {
  return {
    sql: `(EXISTS (SELECT 1 FROM "conversation" AS "gate_room"
      WHERE "gate_room"."id" = ? AND "gate_room"."kind" IN ('team', 'project') AND ${predicate}))`,
    params: [roomId, ...params],
  };
}

/** The window of `bucket` that holds this statement's `now` is below its cap. Binds the actor, then the scope. */
function rateOpenSql(bucket: ConversationRateBucket): string {
  return `COALESCE((SELECT "rate"."request_count" FROM "conversation_rate_limit" AS "rate"
        WHERE "rate"."bucket_kind" = '${bucket}' AND "rate"."actor_id" = ? AND "rate"."scope_id" = ?
          AND "rate"."window_start" = ${rateWindowSql(bucket, "'now'")}), 0) < ${CONVERSATION_RATE_LIMITS[bucket].max}`;
}

/**
 * The active users for whom `holds` is true are exactly the ids of the JSON
 * array bound twice: a person who joined, left or was swapped makes it false,
 * whatever the count. `holds` reads the user as `"live"."user_id"`.
 */
function sameActiveUsersSql(alias: string, holds: string): string {
  return `NOT EXISTS (SELECT 1 FROM json_each(?) AS "${alias}_listed" WHERE "${alias}_listed"."value" NOT IN (
            SELECT "live"."user_id" FROM "member" AS "live" WHERE ${holds}))
        AND NOT EXISTS (SELECT 1 FROM "member" AS "live" WHERE ${holds}
          AND "live"."user_id" NOT IN (SELECT "${alias}_known"."value" FROM json_each(?) AS "${alias}_known"))`;
}

const LIVE_USER = { sql: `"live"."user_id"`, params: [] };

const AUDIENCE_SQL = `(EXISTS (SELECT 1 FROM "project" AS "audience_project"
      INNER JOIN "message" AS "audience_source" ON "audience_source"."id" = ?
      INNER JOIN "conversation" AS "audience_room" ON "audience_room"."id" = "audience_source"."conversation_id"
        AND "audience_room"."kind" IN ('team', 'project')
      WHERE "audience_project"."id" = ? AND "audience_project"."id" = ?
        AND "audience_project"."owner_user_id" = ? AND "audience_project"."lifecycle" = ?
        AND "audience_project"."archived_at" IS ? AND "audience_room"."id" = ?
        AND ${sameActiveUsersSql(
          "viewer",
          activeMemberSeesProjectSql(LIVE_USER, { sql: `"audience_project"."id"`, params: [] }, "viewer").sql,
        )}
        AND ${sameActiveUsersSql(
          "source",
          roomAccessSql("member", LIVE_USER, { sql: `"audience_room"."id"`, params: [] }, "source").sql,
        )}))`;

/** Renders one condition for the root `WHERE` and for the read-only re-check. */
export function renderConversationCondition(
  condition: ConversationRootCondition,
  actorId: string,
  subject: GuardedConditionSubject,
): RenderedRootCondition {
  const access = (rule: "member" | "reader" | "administrator"): RenderedRootCondition => {
    const rendered = roomAccessSql(rule, bound(actorId), bound(writtenRoom(subject)), "gate");
    return { sql: rendered.sql, params: [...rendered.params] };
  };
  /** The team or project of a new room of that kind; `undefined` for a room of another kind. */
  const newRoomOf = (kind: "team" | "project"): string | null | undefined => {
    const values = createValues(subject, "conversation");
    return values.kind === kind ? textValue(values[`${kind}_id`]) : undefined;
  };
  switch (condition.kind) {
    case "conversation_readable":
      return access("reader");
    case "conversation_member":
      return access("member");
    case "conversation_administrable":
      return access("administrator");
    case "conversation_writable":
      return roomGate(writtenRoom(subject), writableRoomSql("gate_room"));
    case "message_reply_root": {
      const rootId = textValue(createValues(subject, "message").root_message_id);
      return roomGate(
        writtenRoom(subject),
        `(? IS NULL OR EXISTS (SELECT 1 FROM "message" AS "reply_root"
          WHERE "reply_root"."id" = ? AND "reply_root"."conversation_id" = "gate_room"."id"
            AND "reply_root"."root_message_id" IS NULL))`,
        [rootId, rootId],
      );
    }
    case "mentioned_users_in_conversation": {
      const member = roomAccessSql(
        "member",
        { sql: `"mentioned"."value"`, params: [] },
        { sql: `"gate_room"."id"`, params: [] },
        "mentioned",
      );
      return roomGate(
        writtenRoom(subject),
        `NOT EXISTS (SELECT 1 FROM json_each(?) AS "mentioned" WHERE NOT ${member.sql})`,
        [JSON.stringify(condition.userIds)],
      );
    }
    case "conversation_rate_open": {
      if (subject.table === "message") {
        const roomId = writtenRoom(subject);
        return roomGate(roomId, rateOpenSql("message_send"), [actorId, roomId]);
      }
      return newRoomOf("team") === undefined
        ? NEVER
        : { sql: `(${rateOpenSql("team_room_create")})`, params: [actorId, actorId] };
    }
    case "conversation_team_administrable": {
      const teamId = newRoomOf("team");
      return teamId === undefined
        ? NEVER
        : {
            sql: `(EXISTS (SELECT 1 FROM "member" AS "team_leader"
          WHERE "team_leader"."user_id" = ? AND "team_leader"."status" = 'active'
            AND ("team_leader"."role" = 'owner'
              OR ("team_leader"."role" IN (${sqlWords(ROOM_LEADER_ROLES)})
                AND EXISTS (SELECT 1 FROM "team_membership" AS "led_team"
                  WHERE "led_team"."team_id" = ? AND "led_team"."user_id" = "team_leader"."user_id")))))`,
            params: [actorId, teamId],
          };
    }
    case "conversation_team_exists": {
      const teamId = newRoomOf("team");
      return teamId === undefined
        ? NEVER
        : { sql: `(EXISTS (SELECT 1 FROM "team" AS "room_team" WHERE "room_team"."id" = ?))`, params: [teamId] };
    }
    case "conversation_project_visible":
    case "conversation_project_leader": {
      const projectId = newRoomOf("project");
      if (projectId === undefined) {
        return NEVER;
      }
      const visible = activeMemberSeesProjectSql(bound(actorId), bound(projectId), "room_project");
      if (condition.kind === "conversation_project_visible") {
        return { sql: visible.sql, params: [...visible.params] };
      }
      return {
        sql: `(${visible.sql} AND EXISTS (SELECT 1 FROM "member" AS "project_leader"
          WHERE "project_leader"."user_id" = ? AND "project_leader"."role" IN (${sqlWords(["owner", ...ROOM_LEADER_ROLES])})))`,
        params: [...visible.params, actorId],
      };
    }
    case "conversation_project_open": {
      const projectId = newRoomOf("project");
      return projectId === undefined
        ? NEVER
        : {
            sql: `(EXISTS (SELECT 1 FROM "project" AS "room_project"
          WHERE "room_project"."id" = ? AND ${openProjectSql("room_project")}))`,
            params: [projectId],
          };
    }
    case "message_source_member": {
      const member = roomAccessSql("member", bound(actorId), { sql: `"source_message"."conversation_id"`, params: [] }, "source");
      createValues(subject, "task");
      return {
        sql: `(EXISTS (SELECT 1 FROM "message" AS "source_message" WHERE "source_message"."id" = ? AND ${member.sql}))`,
        params: [condition.messageId, ...member.params],
      };
    }
    case "task_audience_unchanged": {
      const snapshot = taskAudienceSnapshotSchema.parse(condition.snapshot);
      const viewers = JSON.stringify(snapshot.projectViewerIds);
      const members = JSON.stringify(snapshot.sourceMemberIds);
      return {
        sql: AUDIENCE_SQL,
        params: [
          condition.messageId,
          textValue(createValues(subject, "task").project_id),
          snapshot.projectId,
          snapshot.ownerUserId,
          snapshot.lifecycle,
          snapshot.archivedAt,
          snapshot.sourceRoomId,
          viewers,
          viewers,
          members,
          members,
        ],
      };
    }
  }
}
