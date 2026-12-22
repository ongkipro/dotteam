import {
  CHECKIN_AUTO_LIST_MAX,
  type Checkin,
  type CheckinAutoListItem,
  type CheckinTask,
  type CheckinTodayResponse,
} from "@dotteam/shared/contracts/updates";
import type { CalendarDate, TaskStatus } from "@dotteam/shared";
import { and, desc, eq, exists, gt, gte, lt, notExists, or, sql, type SQL } from "drizzle-orm";
import { alias, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import {
  dailyCheckin,
  dailyCheckinTask,
  member,
  project,
  task,
  taskActivity,
  teamMembership,
  user,
} from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import { checkinWibDate, isCheckinPromptOpen, wibDayBounds } from "./checkin-clock";

// Daily check-in reads (TASK-064, `domain.checkins`, `B02-L2-16`, DEC-022,
// AC-04, AC-14). The auto list is computed from `task_activity`, never typed:
// the tasks whose status changed on the WIB date with the member as the
// actor of a change or as the task's assignee, each with the status of its
// last change that day, under the member's TASK-050 project predicate. A
// stored check-in reference is returned only when the reader sees the task's
// project now, so a check-in never reveals a hidden task. Check-ins of a
// member are readable by that member, the `owner`, and a Director or CTO who
// shares a team with them; anyone else gets the same 404 as for an unknown
// member.

/** Cursor binding of a member's check-in list (`api.pagination`). */
export const CHECKIN_LIST_RESOURCE = "checkins";
export const CHECKIN_LIST_SORT = "wib_date:desc,id:desc";

const laterChange = alias(taskActivity, "later_change");
const ownChange = alias(taskActivity, "own_change");
// `created_at` has whole seconds and `task_activity.id` is a random UUID, so two
// changes in one second are ordered by SQLite's `rowid`: `task_activity` is
// insert-only, so `rowid` follows insertion (commit) order.
// lazy: implicit rowid order; upgrade = an explicit monotonic sequence column.
const activityRowid = sql`"task_activity"."rowid"`;
const laterChangeRowid = sql`"later_change"."rowid"`;
const checkinUser = alias(user, "checkin_user");
const targetTeam = alias(teamMembership, "target_team");

/** A `status_changed` entry inside the WIB day. */
function changedInDay(
  entry: { kind: AnySQLiteColumn; createdAt: AnySQLiteColumn },
  bounds: { start: string; end: string },
): SQL {
  return and(
    eq(entry.kind, "status_changed"),
    gte(entry.createdAt, bounds.start),
    lt(entry.createdAt, bounds.end),
  ) as SQL;
}

export interface CheckinAutoList {
  items: CheckinAutoListItem[];
  truncated: boolean;
}

/**
 * Today's auto list of `scope`'s member for `wibDate`, most recent change
 * first, at most `CHECKIN_AUTO_LIST_MAX`. `task_activity` has no sub-second
 * order, so a task's last change that day is its greatest (`created_at`, `rowid`).
 */
export async function loadCheckinAutoList(
  db: DotteamDb,
  scope: ActorScope,
  wibDate: CalendarDate,
): Promise<CheckinAutoList> {
  const bounds = wibDayBounds(wibDate);
  const rows = await db
    .select({
      taskId: task.id,
      title: task.title,
      projectId: project.id,
      projectName: project.name,
      toStatus: taskActivity.toStatus,
      changedAt: taskActivity.createdAt,
    })
    .from(taskActivity)
    .innerJoin(task, eq(task.id, taskActivity.taskId))
    .innerJoin(project, eq(project.id, task.projectId))
    .where(
      and(
        changedInDay(taskActivity, bounds),
        projectVisibility(scope),
        or(
          eq(task.assigneeUserId, scope.userId),
          exists(
            db
              .select({ one: sql`1` })
              .from(ownChange)
              .where(
                and(
                  eq(ownChange.taskId, taskActivity.taskId),
                  eq(ownChange.actorUserId, scope.userId),
                  changedInDay(ownChange, bounds),
                ),
              ),
          ),
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(laterChange)
            .where(
              and(
                eq(laterChange.taskId, taskActivity.taskId),
                changedInDay(laterChange, bounds),
                or(
                  gt(laterChange.createdAt, taskActivity.createdAt),
                  and(eq(laterChange.createdAt, taskActivity.createdAt), sql`${laterChangeRowid} > ${activityRowid}`),
                ),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(taskActivity.createdAt), desc(activityRowid))
    .limit(CHECKIN_AUTO_LIST_MAX + 1);
  const items: CheckinAutoListItem[] = [];
  for (const row of rows.slice(0, CHECKIN_AUTO_LIST_MAX)) {
    // A `status_changed` entry always names its new status (`taskActivityChild`).
    if (row.toStatus === null) {
      throw new Error("status_changed task activity without a status");
    }
    items.push({
      task: { id: row.taskId, title: row.title },
      project: { id: row.projectId, name: row.projectName },
      toStatus: row.toStatus,
      changedAt: row.changedAt,
    });
  }
  return { items, truncated: rows.length > CHECKIN_AUTO_LIST_MAX };
}

/** The id and version of `userId`'s check-in for `wibDate`, or `null`. */
export async function findOwnCheckinRow(
  db: DotteamDb,
  userId: string,
  wibDate: CalendarDate,
): Promise<{ id: string; version: number } | null> {
  const [row] = await db
    .select({ id: dailyCheckin.id, version: dailyCheckin.version })
    .from(dailyCheckin)
    .where(and(eq(dailyCheckin.userId, userId), eq(dailyCheckin.wibDate, wibDate)))
    .limit(1);
  return row ?? null;
}

/**
 * References of the current `daily_checkin` row the reader sees now, as a
 * JSON array: one correlated subquery, the TASK-050 predicate inside it.
 */
function visibleTasksJsonSql(reader: ActorScope): SQL<string> {
  return sql<string>`(SELECT json_group_array(json_object('taskId', ${task.id}, 'title', ${task.title}, 'projectId', ${project.id}, 'projectName', ${project.name}, 'toStatus', ${dailyCheckinTask.toStatus})) FROM ${dailyCheckinTask} INNER JOIN ${task} ON ${task.id} = ${dailyCheckinTask.taskId} INNER JOIN ${project} ON ${project.id} = ${task.projectId} WHERE ${dailyCheckinTask.dailyCheckinId} = ${dailyCheckin.id} AND ${projectVisibility(reader)})`;
}

interface CheckinRow {
  id: string;
  userId: string;
  userName: string;
  wibDate: string;
  note: string;
  tasksJson: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

interface StoredTaskReference {
  taskId: string;
  title: string;
  projectId: string;
  projectName: string;
  toStatus: TaskStatus;
}

function toCheckin(row: CheckinRow): Checkin {
  const tasks: CheckinTask[] = (JSON.parse(row.tasksJson) as StoredTaskReference[])
    .map((reference) => ({
      task: { id: reference.taskId, title: reference.title },
      project: { id: reference.projectId, name: reference.projectName },
      toStatus: reference.toStatus,
    }))
    .toSorted((left, right) =>
      left.task.title === right.task.title
        ? left.task.id < right.task.id
          ? -1
          : 1
        : left.task.title < right.task.title
          ? -1
          : 1,
    );
  return {
    id: row.id,
    user: { id: row.userId, name: row.userName },
    wibDate: row.wibDate,
    note: row.note,
    tasks,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    version: row.version,
  };
}

function selectCheckins(db: DotteamDb, reader: ActorScope, conditions: (SQL | undefined)[]) {
  return db
    .select({
      id: dailyCheckin.id,
      userId: dailyCheckin.userId,
      userName: checkinUser.name,
      wibDate: dailyCheckin.wibDate,
      note: dailyCheckin.note,
      tasksJson: visibleTasksJsonSql(reader),
      createdAt: dailyCheckin.createdAt,
      updatedAt: dailyCheckin.updatedAt,
      version: dailyCheckin.version,
    })
    .from(dailyCheckin)
    .innerJoin(checkinUser, eq(checkinUser.id, dailyCheckin.userId))
    .where(and(...conditions));
}

/** One check-in by id with the references `reader` sees; the caller decides whether `reader` may read it. */
export async function findCheckin(db: DotteamDb, reader: ActorScope, checkinId: string): Promise<Checkin | null> {
  const [row] = await selectCheckins(db, reader, [eq(dailyCheckin.id, checkinId)]).limit(1);
  return row === undefined ? null : toCheckin(row);
}

/** `userId`'s check-in for `wibDate` with the references `reader` sees, or `null`. */
export async function findCheckinOn(
  db: DotteamDb,
  reader: ActorScope,
  userId: string,
  wibDate: CalendarDate,
): Promise<Checkin | null> {
  const [row] = await selectCheckins(db, reader, [
    eq(dailyCheckin.userId, userId),
    eq(dailyCheckin.wibDate, wibDate),
  ]).limit(1);
  return row === undefined ? null : toCheckin(row);
}

/**
 * Whether `reader` may read `targetUserId`'s check-ins (`B02-L2-16`): the
 * member themself, the `owner` (for any user with a `member` row), or a
 * Director or CTO who shares a team with the target, read at request time.
 */
export async function canReadCheckinsOf(db: DotteamDb, reader: ActorScope, targetUserId: string): Promise<boolean> {
  if (targetUserId === reader.userId) {
    return true;
  }
  if (reader.role === "owner") {
    const [target] = await db
      .select({ id: member.id })
      .from(member)
      .where(eq(member.userId, targetUserId))
      .limit(1);
    return target !== undefined;
  }
  if (reader.role !== "director" && reader.role !== "cto") {
    return false;
  }
  const [shared] = await db
    .select({ teamId: teamMembership.teamId })
    .from(teamMembership)
    .innerJoin(targetTeam, eq(targetTeam.teamId, teamMembership.teamId))
    .where(and(eq(teamMembership.userId, reader.userId), eq(targetTeam.userId, targetUserId)))
    .limit(1);
  return shared !== undefined;
}

/** Up to `fetchLimit` check-ins of `targetUserId`, newest WIB date first, after the cursor. */
export async function listCheckins(
  db: DotteamDb,
  reader: ActorScope,
  targetUserId: string,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<Checkin[]> {
  const { after } = page;
  const rows = await selectCheckins(db, reader, [
    eq(dailyCheckin.userId, targetUserId),
    after === null
      ? undefined
      : or(
          lt(dailyCheckin.wibDate, after.sortValue),
          and(eq(dailyCheckin.wibDate, after.sortValue), lt(dailyCheckin.id, after.id)),
        ),
  ])
    .orderBy(desc(dailyCheckin.wibDate), desc(dailyCheckin.id))
    .limit(page.fetchLimit);
  return rows.map(toCheckin);
}

/** Cursor position of a check-in: its WIB date and id. */
export function checkinPosition(checkin: Checkin): CursorPosition {
  return { sortValue: checkin.wibDate, id: checkin.id };
}

/**
 * `GET /api/v1/checkins/today` for `scope`'s member at the server clock
 * `now`: the WIB date, the prompt, today's auto list and any check-in.
 */
export async function readCheckinToday(db: DotteamDb, scope: ActorScope, now: number): Promise<CheckinTodayResponse> {
  const wibDate = checkinWibDate(now);
  const autoList = await loadCheckinAutoList(db, scope, wibDate);
  const checkin = await findCheckinOn(db, scope, scope.userId, wibDate);
  return {
    ok: true,
    wibDate,
    promptOpen: isCheckinPromptOpen(now, checkin !== null),
    autoList: autoList.items,
    autoListTruncated: autoList.truncated,
    checkin,
  };
}
