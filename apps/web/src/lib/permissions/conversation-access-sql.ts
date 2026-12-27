import { ARCHIVABLE_PROJECT_LIFECYCLES } from "./project-authority";
import {
  activeMemberSeesProjectSql,
  assertScopeSql,
  quoteName,
  type RenderedVisibilitySql,
} from "./project-visibility-sql";

// The single SQL text of `HM-R1` (TASK-188, DEC-036, DEC-039): who takes part
// in, reads and administers a room, decided from current rows inside the
// statement that uses it. The guard's room conditions, the notification
// recipients and the outbox recheck render it, and message reads join it on
// their own rows (`HM-R3`). A `dm` room has no member, reader or administrator
// while TASK-117 is deferred: every text names the kinds it accepts.

/**
 * - `member`: an active user in the team of the channel (the `owner` too), or
 *   one who sees the project of the discussion.
 * - `reader`: a member, or the active `owner` under oversight.
 * - `administrator`: the active `owner`, or a Director or CTO who is a member.
 */
export type RoomAccess = "member" | "reader" | "administrator";

/** Roles that administer the rooms they belong to; the `owner` administers every room. */
export const ROOM_LEADER_ROLES = ["director", "cto"] as const;

/** A list of fixed words as SQL text. */
export function sqlWords(words: readonly string[]): string {
  return words.map((word) => `'${word}'`).join(", ");
}

/**
 * `user` has `access` to the room `roomId` now. `user.sql` and `roomId.sql`
 * are each `?` or a qualified column. An absent room, a `dm` room and an
 * inactive user never hold. `aliasPrefix` names every table this text reads.
 * Binds `user.params`, then `roomId.params`.
 */
export function roomAccessSql(
  access: RoomAccess,
  user: RenderedVisibilitySql,
  roomId: RenderedVisibilitySql,
  aliasPrefix: string,
): RenderedVisibilitySql {
  assertScopeSql(user, roomId);
  const room = quoteName(`${aliasPrefix}_room`);
  const person = quoteName(`${aliasPrefix}_person`);
  const membership = quoteName(`${aliasPrefix}_room_team`);
  const seesProject = activeMemberSeesProjectSql(
    { sql: `${person}."user_id"`, params: [] },
    { sql: `${room}."project_id"`, params: [] },
    `${aliasPrefix}_visible`,
  ).sql;
  const member = `((${room}."kind" = 'team' AND EXISTS (SELECT 1 FROM "team_membership" AS ${membership}
          WHERE ${membership}."team_id" = ${room}."team_id" AND ${membership}."user_id" = ${person}."user_id"))
        OR (${room}."kind" = 'project' AND ${seesProject}))`;
  const rule = {
    member,
    reader: `(${person}."role" = 'owner' OR ${member})`,
    administrator: `(${person}."role" = 'owner' OR (${person}."role" IN (${sqlWords(ROOM_LEADER_ROLES)}) AND ${member}))`,
  }[access];
  return {
    sql: `(EXISTS (SELECT 1 FROM "conversation" AS ${room}
      INNER JOIN "member" AS ${person} ON ${person}."user_id" = ${user.sql} AND ${person}."status" = 'active'
      WHERE ${room}."id" = ${roomId.sql} AND ${room}."kind" IN ('team', 'project')
        AND ${rule}))`,
    params: [...user.params, ...roomId.params],
  };
}

/** The project row `projectAlias` is open: neither closed nor archived. */
export function openProjectSql(projectAlias: string): string {
  const project = quoteName(projectAlias);
  return `(${project}."archived_at" IS NULL AND ${project}."lifecycle" NOT IN (${sqlWords(ARCHIVABLE_PROJECT_LIFECYCLES)}))`;
}

/** The room row `roomAlias` takes messages and administration: a channel that is not archived, or an open project's discussion. */
export function writableRoomSql(roomAlias: string): string {
  const room = quoteName(roomAlias);
  return `((${room}."kind" = 'team' AND ${room}."archived_at" IS NULL)
        OR (${room}."kind" = 'project' AND EXISTS (SELECT 1 FROM "project" AS "writable_room_project"
          WHERE "writable_room_project"."id" = ${room}."project_id" AND ${openProjectSql("writable_room_project")})))`;
}
