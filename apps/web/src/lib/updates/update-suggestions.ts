import { addCalendarDays, wibStartOfDay, type CalendarDate } from "@dotteam/shared";
import {
  UPDATE_SUGGESTIONS_MAX,
  type UpdateSuggestedBlocker,
  type UpdateSuggestedTask,
} from "@dotteam/shared/contracts/updates";
import { and, asc, desc, eq, gt, gte, lt, ne, notExists, or, sql } from "drizzle-orm";
import { alias, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import { blocker, project, task, taskActivity, user } from "../../db/schema";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";

// Update composer suggestions (TASK-064, `domain.updates`, `B02-L2-15`,
// DEC-022): what the records already hold for one project and WIB period, so
// a member never retypes it. Completed tasks are the project's tasks with a
// `status_changed` → `done` entry in `task_activity` inside the period that
// are still `done` now (a reopened task is not reported as completed, spec 02
// "not copied as fabricated claims"); open blockers are the project's
// unresolved blockers. Both are live references, read under the TASK-050
// predicate, so a hidden project yields nothing. Nothing is written.

const assignee = alias(user, "suggested_assignee");
const blockerOwner = alias(user, "suggested_blocker_owner");
const laterDone = alias(taskActivity, "later_done");
// `created_at` has whole seconds and `task_activity.id` is a random UUID, so two
// entries in one second are ordered by SQLite's `rowid`: `task_activity` is
// insert-only, so `rowid` follows insertion (commit) order (`B03-L1-08`, as in
// `checkin-read.ts` and `task-read.ts`).
// lazy: implicit rowid order; upgrade = an explicit monotonic sequence column.
const activityRowid = sql`"task_activity"."rowid"`;
const laterDoneRowid = sql`"later_done"."rowid"`;

/** UTC bounds `[start, end)` of WIB calendar dates `periodStart`..`periodEnd` (DEC-013). */
export function wibPeriodBounds(periodStart: CalendarDate, periodEnd: CalendarDate): { start: string; end: string } {
  return { start: wibStartOfDay(periodStart), end: wibStartOfDay(addCalendarDays(periodEnd, 1)) };
}

export interface UpdateSuggestions {
  completedTasks: UpdateSuggestedTask[];
  completedTasksTruncated: boolean;
  openBlockers: UpdateSuggestedBlocker[];
  openBlockersTruncated: boolean;
}

/**
 * Suggestions for `projectId` over the WIB period. Both lists come from one
 * `batch()` (one SQLite snapshot). `task_activity` has no sub-second order,
 * so the last `done` entry of a task is the greatest (`created_at`, `rowid`),
 * and tasks done in one second list the latest insertion first.
 */
export async function loadUpdateSuggestions(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  period: { periodStart: CalendarDate; periodEnd: CalendarDate },
): Promise<UpdateSuggestions> {
  const { start, end } = wibPeriodBounds(period.periodStart, period.periodEnd);
  const doneInPeriod = (entry: { kind: AnySQLiteColumn; toStatus: AnySQLiteColumn; createdAt: AnySQLiteColumn }) =>
    and(
      eq(entry.kind, "status_changed"),
      eq(entry.toStatus, "done"),
      gte(entry.createdAt, start),
      lt(entry.createdAt, end),
    );
  const [taskRows, blockerRows] = await db.batch([
    db
      .select({
        taskId: task.id,
        title: task.title,
        assigneeId: task.assigneeUserId,
        assigneeName: assignee.name,
        doneAt: taskActivity.createdAt,
      })
      .from(taskActivity)
      .innerJoin(task, eq(task.id, taskActivity.taskId))
      .innerJoin(project, eq(project.id, task.projectId))
      .leftJoin(assignee, eq(assignee.id, task.assigneeUserId))
      .where(
        and(
          eq(taskActivity.projectId, projectId),
          eq(task.projectId, projectId),
          projectVisibility(scope),
          eq(task.status, "done"),
          doneInPeriod(taskActivity),
          notExists(
            db
              .select({ one: sql`1` })
              .from(laterDone)
              .where(
                and(
                  eq(laterDone.taskId, taskActivity.taskId),
                  doneInPeriod(laterDone),
                  or(
                    gt(laterDone.createdAt, taskActivity.createdAt),
                    and(eq(laterDone.createdAt, taskActivity.createdAt), sql`${laterDoneRowid} > ${activityRowid}`),
                  ),
                ),
              ),
          ),
        ),
      )
      .orderBy(desc(taskActivity.createdAt), desc(activityRowid))
      .limit(UPDATE_SUGGESTIONS_MAX + 1),
    db
      .select({
        id: blocker.id,
        // Aliased: D1 batch rows are keyed by column name, and `task.id`
        // would collide with `blocker.id` and shift every later column.
        taskId: sql<string>`${task.id}`.as("blocker_task_id"),
        taskTitle: task.title,
        status: blocker.status,
        impact: blocker.impact,
        nextAction: blocker.nextAction,
        followUpDate: blocker.followUpDate,
        required: blocker.required,
        critical: blocker.critical,
        ownerId: blocker.ownerUserId,
        ownerName: blockerOwner.name,
      })
      .from(blocker)
      .innerJoin(task, eq(task.id, blocker.taskId))
      .innerJoin(project, eq(project.id, blocker.projectId))
      .innerJoin(blockerOwner, eq(blockerOwner.id, blocker.ownerUserId))
      .where(and(eq(blocker.projectId, projectId), projectVisibility(scope), ne(blocker.status, "resolved")))
      .orderBy(asc(blocker.followUpDate), asc(blocker.id))
      .limit(UPDATE_SUGGESTIONS_MAX + 1),
  ]);
  return {
    completedTasks: taskRows.slice(0, UPDATE_SUGGESTIONS_MAX).map((row) => ({
      task: { id: row.taskId, title: row.title },
      assignee: row.assigneeId === null ? null : { id: row.assigneeId, name: row.assigneeName ?? "" },
      doneAt: row.doneAt,
    })),
    completedTasksTruncated: taskRows.length > UPDATE_SUGGESTIONS_MAX,
    openBlockers: blockerRows.slice(0, UPDATE_SUGGESTIONS_MAX).map((row) => ({
      id: row.id,
      task: { id: row.taskId, title: row.taskTitle },
      // `ne(status, 'resolved')` leaves only these two.
      status: row.status as "open" | "mitigating",
      impact: row.impact,
      nextAction: row.nextAction,
      followUpDate: row.followUpDate,
      required: row.required,
      critical: row.critical,
      owner: { id: row.ownerId, name: row.ownerName },
    })),
    openBlockersTruncated: blockerRows.length > UPDATE_SUGGESTIONS_MAX,
  };
}
