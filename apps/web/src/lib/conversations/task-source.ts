import { sha256Hex, type ProjectLifecycle } from "@dotteam/shared";
import {
  TASK_AUDIENCE_IDS_MAX,
  taskAudienceCanonicalString,
  type ConversationKind,
  type ConversationRef,
  type TaskAudienceSnapshot,
  type TaskSourceResponse,
} from "@dotteam/shared/contracts/conversations";
import { sql } from "drizzle-orm";
import { readScopedRows } from "../coordination/scoped-statements";
import { roomAccessSql } from "../permissions/conversation-access-sql";
import {
  activeMemberSeesProjectSql,
  visibilitySqlToDrizzle,
  type RenderedVisibilitySql,
} from "../permissions/project-visibility-sql";

// The link between a message and the tasks made from it (TASK-115,
// `domain.task-source`, AC-24, `HM-L1-03`, DEC-034). The audience is one
// statement, so its two lists and the project row are of one moment. It uses
// the same SQL texts as the guard condition `task_audience_unchanged`, which
// compares this snapshot again inside the write. Both reads need a member of
// the source room; the `owner` under oversight is none (`HM-R2`).

const userOf = (actorId: string): RenderedVisibilitySql => ({ sql: "?", params: [actorId] });
const column = (sqlText: string): RenderedVisibilitySql => ({ sql: sqlText, params: [] });

export type TaskAudience =
  | { ok: true; project: { id: string; name: string }; source: ConversationRef; snapshot: TaskAudienceSnapshot; revision: string }
  /** One of the lists is longer than `TASK_AUDIENCE_IDS_MAX`, so it has no revision. */
  | { ok: false };

interface AudienceRow {
  project_id: string;
  project_name: string;
  owner_user_id: string;
  lifecycle: ProjectLifecycle;
  archived_at: string | null;
  room_id: string;
  room_kind: ConversationKind;
  room_name: string;
  viewers_json: string;
  members_json: string;
}

/**
 * Who sees `projectId` and who is in the room of `messageId` now; `null` when
 * the actor does not see the project or is no member of that room, or when one
 * of the two is absent.
 */
export async function readTaskAudience(
  d1: D1Database,
  actorId: string,
  projectId: string,
  messageId: string,
): Promise<TaskAudience | null> {
  const destination = column(`"destination"."id"`);
  // Not `"source_room"`: the room rule with the prefix "source" reads a table of that name, which would shadow it.
  const sourceRoom = column(`"origin_room"."id"`);
  const live = column(`"live"."user_id"`);
  const [[row]] = await readScopedRows<[AudienceRow[]]>(d1, [
    sql`SELECT "destination"."id" AS "project_id", "destination"."name" AS "project_name", "destination"."owner_user_id",
        "destination"."lifecycle", "destination"."archived_at",
        "origin_room"."id" AS "room_id", "origin_room"."kind" AS "room_kind", COALESCE("origin_room"."name", "room_project"."name") AS "room_name",
        (SELECT json_group_array("live"."user_id") FROM "member" AS "live"
          WHERE ${visibilitySqlToDrizzle(activeMemberSeesProjectSql(live, destination, "viewer"))}) AS "viewers_json",
        (SELECT json_group_array("live"."user_id") FROM "member" AS "live"
          WHERE ${visibilitySqlToDrizzle(roomAccessSql("member", live, sourceRoom, "source"))}) AS "members_json"
      FROM "project" AS "destination"
      INNER JOIN "message" AS "source_message" ON "source_message"."id" = ${messageId}
      INNER JOIN "conversation" AS "origin_room" ON "origin_room"."id" = "source_message"."conversation_id"
      LEFT JOIN "project" AS "room_project" ON "room_project"."id" = "origin_room"."project_id"
      WHERE "destination"."id" = ${projectId}
        AND ${visibilitySqlToDrizzle(activeMemberSeesProjectSql(userOf(actorId), destination, "actor"))}
        AND ${visibilitySqlToDrizzle(roomAccessSql("member", userOf(actorId), sourceRoom, "actor"))}`,
  ]);
  if (row === undefined) {
    return null;
  }
  const projectViewerIds = JSON.parse(row.viewers_json) as string[];
  const sourceMemberIds = JSON.parse(row.members_json) as string[];
  if (projectViewerIds.length > TASK_AUDIENCE_IDS_MAX || sourceMemberIds.length > TASK_AUDIENCE_IDS_MAX) {
    return { ok: false };
  }
  const snapshot: TaskAudienceSnapshot = {
    projectId: row.project_id,
    ownerUserId: row.owner_user_id,
    lifecycle: row.lifecycle,
    archivedAt: row.archived_at,
    sourceRoomId: row.room_id,
    projectViewerIds,
    sourceMemberIds,
  };
  return {
    ok: true,
    project: { id: row.project_id, name: row.project_name },
    source: { id: row.room_id, kind: row.room_kind, name: row.room_name },
    snapshot,
    revision: await sha256Hex(taskAudienceCanonicalString(snapshot)),
  };
}

interface TaskSourceRow {
  message_id: string | null;
  root_message_id: string | null;
  room_id: string;
  room_kind: ConversationKind;
  room_name: string;
}

/**
 * `GET /api/v1/tasks/:taskId/source`: `null` when the actor does not see the
 * task. A task without a source and one whose source the actor cannot reach
 * give the same answer.
 */
export async function readTaskSource(d1: D1Database, actorId: string, taskId: string): Promise<TaskSourceResponse | null> {
  const [[row]] = await readScopedRows<[TaskSourceRow[]]>(d1, [
    sql`SELECT "source_message"."id" AS "message_id", "source_message"."root_message_id",
        "source_room"."id" AS "room_id", "source_room"."kind" AS "room_kind", COALESCE("source_room"."name", "room_project"."name") AS "room_name"
      FROM "task" AS "linked_task"
      LEFT JOIN "message_task_source" AS "link" ON "link"."task_id" = "linked_task"."id"
      LEFT JOIN "message" AS "source_message" ON "source_message"."id" = "link"."message_id"
        AND ${visibilitySqlToDrizzle(roomAccessSql("member", userOf(actorId), column(`"source_message"."conversation_id"`), "source"))}
      LEFT JOIN "conversation" AS "source_room" ON "source_room"."id" = "source_message"."conversation_id"
      LEFT JOIN "project" AS "room_project" ON "room_project"."id" = "source_room"."project_id"
      WHERE "linked_task"."id" = ${taskId}
        AND ${visibilitySqlToDrizzle(activeMemberSeesProjectSql(userOf(actorId), column(`"linked_task"."project_id"`), "actor"))}`,
  ]);
  if (row === undefined) {
    return null;
  }
  return {
    ok: true,
    source:
      row.message_id === null
        ? null
        : {
            messageId: row.message_id,
            rootId: row.root_message_id,
            conversation: { id: row.room_id, kind: row.room_kind, name: row.room_name },
          },
  };
}
