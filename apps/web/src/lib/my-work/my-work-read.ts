import { addCalendarDays, epochMsToInstant, toWibCalendarDate, type CalendarDate, type TaskStatus } from "@dotteam/shared";
import {
  MY_WORK_GROUPS,
  MY_WORK_MAX_ROWS,
  type MyWorkGroup,
  type MyWorkGroupItems,
  type MyWorkItem,
} from "@dotteam/shared/contracts/inbox";
import type { TaskPriority } from "@dotteam/shared/contracts/tasks";
import { and, asc, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import { blocker, member, project, task, user } from "../../db/schema";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";

// My Work read (`domain.my-work`, TASK-065, UI-05, AC-03, AC-14). The caller's
// non-terminal assigned tasks plus their review queue (`B02-L2-06`: `in_review`
// tasks whose designated reviewer is the caller, or with no designated
// reviewer on a project the caller is the accountable owner of), each in a
// project the caller can see now (the TASK-050 predicate on every query).
// Rows are grouped against today in WIB (`B02-L2-19`, DEC-013): WIB is UTC+7
// with no daylight saving, so a WIB day starts at 17:00 UTC. A task assigned
// to the caller is always grouped as the caller's own work, never as review.
// At most `MY_WORK_MAX_ROWS` rows across all groups, in group order.

/** Statuses of open work (`done` and `canceled` are terminal). */
export const MY_WORK_OPEN_STATUSES = ["backlog", "ready", "in_progress", "in_review"] as const satisfies readonly TaskStatus[];

/** Days after today that still count as `next_7_days`. */
export const MY_WORK_NEXT_DAYS = 7;

const assigneeUser = alias(user, "my_work_assignee");
const reviewerUser = alias(user, "my_work_reviewer");

/** 1 when the task is not terminal and has an unresolved blocker. */
const blockedSql = sql<number>`(${task.status} NOT IN ('done', 'canceled') AND EXISTS (SELECT 1 FROM ${blocker} WHERE ${blocker.taskId} = ${task.id} AND ${blocker.status} <> 'resolved'))`;

/** 1 when the task has an assignee who is no longer an active member (`B02-L2-04`). */
const needsReassignmentSql = sql<number>`(${task.assigneeUserId} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${member} WHERE ${member.userId} = ${task.assigneeUserId} AND ${member.status} = 'active'))`;

const rowColumns = {
  id: task.id,
  projectId: task.projectId,
  projectName: project.name,
  title: task.title,
  status: task.status,
  priority: task.priority,
  assigneeId: task.assigneeUserId,
  assigneeName: assigneeUser.name,
  reviewerId: task.reviewerUserId,
  reviewerName: reviewerUser.name,
  startDate: task.startDate,
  dueDate: task.dueDate,
  blocked: blockedSql,
  needsReassignment: needsReassignmentSql,
  updatedAt: task.updatedAt,
  version: task.version,
};

/** Due date with undated last, then priority (P0 first), then `id`. */
const dueOrder = [sql`${task.dueDate} IS NULL`, asc(task.dueDate), asc(task.priority), asc(task.id)];

function baseQuery(db: DotteamDb) {
  return db
    .select(rowColumns)
    .from(task)
    .innerJoin(project, eq(project.id, task.projectId))
    .leftJoin(assigneeUser, eq(assigneeUser.id, task.assigneeUserId))
    .leftJoin(reviewerUser, eq(reviewerUser.id, task.reviewerUserId));
}

/**
 * The caller's open assigned tasks in visible projects, in group order:
 * dated tasks by due date (overdue, today, next 7 days and later are
 * consecutive due-date ranges), then undated, then `backlog` (`not_ready`).
 * Exposed so the plan test reads the exact SQL the route runs.
 */
export function myAssignedTasksQuery(db: DotteamDb, scope: ActorScope, fetchLimit: number) {
  return baseQuery(db)
    .where(
      and(
        eq(task.assigneeUserId, scope.userId),
        inArray(task.status, [...MY_WORK_OPEN_STATUSES]),
        projectVisibility(scope),
      ),
    )
    .orderBy(sql`(${task.status} = 'backlog')`, ...dueOrder)
    .limit(fetchLimit);
}

/**
 * The caller's review queue (`B02-L2-06`) in visible projects, excluding
 * tasks assigned to the caller. Exposed for the plan test.
 */
export function myReviewQueueQuery(db: DotteamDb, scope: ActorScope, fetchLimit: number) {
  const reviewsFor: SQL = or(
    eq(task.reviewerUserId, scope.userId),
    and(isNull(task.reviewerUserId), eq(project.ownerUserId, scope.userId)),
  ) as SQL;
  return baseQuery(db)
    .where(
      and(
        eq(task.status, "in_review"),
        reviewsFor,
        or(isNull(task.assigneeUserId), ne(task.assigneeUserId, scope.userId)),
        projectVisibility(scope),
      ),
    )
    .orderBy(...dueOrder)
    .limit(fetchLimit);
}

type MyWorkRow = Awaited<ReturnType<typeof myAssignedTasksQuery>>[number];

function toMyWorkItem(row: MyWorkRow): MyWorkItem {
  return {
    id: row.id,
    projectId: row.projectId,
    projectName: row.projectName,
    title: row.title,
    status: row.status,
    priority: row.priority as TaskPriority,
    assignee: row.assigneeId === null ? null : { id: row.assigneeId, name: row.assigneeName ?? "" },
    reviewer: row.reviewerId === null ? null : { id: row.reviewerId, name: row.reviewerName ?? "" },
    startDate: row.startDate,
    dueDate: row.dueDate,
    blocked: Number(row.blocked) === 1,
    needsReassignment: Number(row.needsReassignment) === 1,
    updatedAt: row.updatedAt,
    version: row.version,
  };
}

/** The WIB calendar date (DEC-013) at the server clock `nowMs`. */
export function wibTodayAt(nowMs: number): CalendarDate {
  return toWibCalendarDate(epochMsToInstant(nowMs));
}

/** The group of one of the caller's own open tasks against WIB `today` (`B02-L2-19`). */
export function myWorkGroupOf(item: { status: TaskStatus; dueDate: string | null }, today: CalendarDate): MyWorkGroup {
  if (item.status === "backlog") {
    return "not_ready";
  }
  if (item.dueDate === null) {
    return "no_date";
  }
  if (item.dueDate < today) {
    return "overdue";
  }
  if (item.dueDate === today) {
    return "today";
  }
  return item.dueDate <= addCalendarDays(today, MY_WORK_NEXT_DAYS) ? "next_7_days" : "later";
}

export interface MyWork {
  today: CalendarDate;
  groups: MyWorkGroupItems[];
  truncated: boolean;
}

/**
 * Groups review rows and the caller's own rows (each already in group order)
 * into every `MY_WORK_GROUPS` group, keeping at most `MY_WORK_MAX_ROWS` rows
 * in group order; a task listed twice keeps its review row.
 */
export function groupMyWork(
  reviewItems: readonly MyWorkItem[],
  assignedItems: readonly MyWorkItem[],
  today: CalendarDate,
): MyWork {
  const seen = new Set<string>();
  const ordered: { group: MyWorkGroup; item: MyWorkItem }[] = [];
  for (const item of reviewItems) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      ordered.push({ group: "review", item });
    }
  }
  for (const item of assignedItems) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      ordered.push({ group: myWorkGroupOf(item, today), item });
    }
  }
  const rank = (group: MyWorkGroup) => MY_WORK_GROUPS.indexOf(group);
  // A stable sort keeps each query's due-date, priority and id order inside a group.
  const sorted = ordered.toSorted((left, right) => rank(left.group) - rank(right.group));
  const kept = sorted.slice(0, MY_WORK_MAX_ROWS);
  return {
    today,
    groups: MY_WORK_GROUPS.map((group) => ({
      group,
      items: kept.filter((entry) => entry.group === group).map((entry) => entry.item),
    })),
    truncated: sorted.length > MY_WORK_MAX_ROWS,
  };
}

/**
 * My Work of `scope` at the server clock `nowMs`. Each query reads one row
 * more than the cap, so `truncated` is exact.
 */
export async function readMyWork(db: DotteamDb, scope: ActorScope, nowMs: number): Promise<MyWork> {
  const fetchLimit = MY_WORK_MAX_ROWS + 1;
  // Sequential, not one `db.batch()`: Drizzle maps a batched row by column
  // name, which collapses the joined `name` columns. Both queries carry the
  // predicate, and a task in both keeps one row.
  const reviewRows = await myReviewQueueQuery(db, scope, fetchLimit);
  const assignedRows = await myAssignedTasksQuery(db, scope, fetchLimit);
  return groupMyWork(reviewRows.map(toMyWorkItem), assignedRows.map(toMyWorkItem), wibTodayAt(nowMs));
}
