import {
  COORDINATION_TIME_ZONE,
  WEEKLY_SUMMARY_BASIS,
  WEEKLY_SUMMARY_STALE_PROJECTS_MAX,
  weekStartOf,
  type WeeklySummary,
} from "@dotteam/shared/contracts/coordination";
import {
  addCalendarDays,
  epochMsToInstant,
  toWibCalendarDate,
  wibStartOfDay,
  type CalendarDate,
} from "@dotteam/shared";
import { sql, type SQL } from "drizzle-orm";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import { readScopedRows } from "./scoped-statements";

// Weekly summary (TASK-084, `domain.weekly-summary`, `B03-L2-11`, DEC-013,
// AC-14): Monday–Sunday WIB counts over the reader's visible projects only.
// A `summary_project` CTE selects them through the single TASK-050
// predicate (`projectVisibility(scope)`) and every count joins it on a
// `project_id` index, so a hidden project's records never reach a number.
// Event times are UTC instants compared with the WIB week's UTC bounds
// `[Monday 00:00 WIB, next Monday 00:00 WIB)`; date-only deadlines compare as
// WIB calendar dates. Stale projects are `active` projects whose freshness
// clock (the latest of their last posted update, last activation and
// creation, as `project-snapshot.ts` computes health) at the end of the
// window is older than their `update_cadence_days`. The window ends at
// `computedAt` inclusive for the current week (so a record written in that
// second counts, as in the week's counts) and before next Monday 00:00 WIB
// for a past week. Two statements in one D1 batch (one snapshot).

export type WeeklySummaryOutcome =
  | { ok: true; summary: WeeklySummary }
  /** `weekStart` lies after the current WIB week: nothing has happened yet. */
  | { ok: false; code: "FUTURE_WEEK" };

interface CountRow {
  project_count: number;
  tasks_completed: number;
  tasks_created: number;
  tasks_due: number;
  updates_posted: number;
  blockers_raised: number;
  blockers_resolved: number;
  handovers_offered: number;
  handovers_acknowledged: number;
  handovers_escalated: number;
  milestones_verified: number;
  milestones_due: number;
}

interface StaleRow {
  id: string;
  name: string;
  update_cadence_days: number;
  last_posted_at: string | null;
  total: number;
}

export async function readWeeklySummary(
  d1: D1Database,
  scope: ActorScope,
  requestedWeekStart: CalendarDate | undefined,
  nowMs: number = Date.now(),
): Promise<WeeklySummaryOutcome> {
  const computedAt = epochMsToInstant(nowMs);
  const currentWeekStart = weekStartOf(toWibCalendarDate(computedAt));
  const weekStart = requestedWeekStart ?? currentWeekStart;
  if (weekStart > currentWeekStart) {
    return { ok: false, code: "FUTURE_WEEK" };
  }
  const weekEnd = addCalendarDays(weekStart, 6);
  const start = wibStartOfDay(weekStart);
  const end = wibStartOfDay(addCalendarDays(weekStart, 7));
  const isCurrentWeek = weekStart === currentWeekStart;
  const asOf = isCurrentWeek ? computedAt : end;
  /** `column` lies inside the window: up to `computedAt` inclusive now, before `end` for a past week. */
  const withinWindow = (column: SQL) => (isCurrentWeek ? sql`${column} <= ${asOf}` : sql`${column} < ${asOf}`);

  const summaryProjects = sql`"summary_project" AS (
    SELECT "project"."id" AS "id", "project"."name" AS "name", "project"."lifecycle" AS "lifecycle",
      "project"."update_cadence_days" AS "update_cadence_days", "project"."created_at" AS "created_at"
    FROM "project" WHERE ${projectVisibility(scope)})`;
  const eventKindCount = (kind: string) => sql`(SELECT COUNT(*) FROM "summary_project"
      INNER JOIN "handover" ON "handover"."project_id" = "summary_project"."id"
      INNER JOIN "handover_event" ON "handover_event"."handover_id" = "handover"."id"
      WHERE "handover_event"."kind" = ${kind} AND "handover_event"."created_at" >= ${start} AND "handover_event"."created_at" < ${end})`;

  const [countRows, staleRows] = await readScopedRows<[CountRow[], StaleRow[]]>(d1, [
    sql`WITH ${summaryProjects}
      SELECT
        (SELECT COUNT(*) FROM "summary_project") AS "project_count",
        (SELECT COUNT(DISTINCT "task_activity"."task_id") FROM "summary_project"
          INNER JOIN "task_activity" ON "task_activity"."project_id" = "summary_project"."id"
          WHERE "task_activity"."kind" = 'status_changed' AND "task_activity"."to_status" = 'done'
            AND "task_activity"."created_at" >= ${start} AND "task_activity"."created_at" < ${end}) AS "tasks_completed",
        (SELECT COUNT(*) FROM "summary_project" INNER JOIN "task" ON "task"."project_id" = "summary_project"."id"
          WHERE "task"."created_at" >= ${start} AND "task"."created_at" < ${end}) AS "tasks_created",
        (SELECT COUNT(*) FROM "summary_project" INNER JOIN "task" ON "task"."project_id" = "summary_project"."id"
          WHERE "task"."due_date" >= ${weekStart} AND "task"."due_date" <= ${weekEnd} AND "task"."status" <> 'canceled') AS "tasks_due",
        (SELECT COUNT(*) FROM "summary_project" INNER JOIN "project_update" ON "project_update"."project_id" = "summary_project"."id"
          WHERE "project_update"."status" = 'posted'
            AND "project_update"."posted_at" >= ${start} AND "project_update"."posted_at" < ${end}) AS "updates_posted",
        (SELECT COUNT(*) FROM "summary_project" INNER JOIN "blocker" ON "blocker"."project_id" = "summary_project"."id"
          WHERE "blocker"."created_at" >= ${start} AND "blocker"."created_at" < ${end}) AS "blockers_raised",
        (SELECT COUNT(*) FROM "summary_project" INNER JOIN "blocker" ON "blocker"."project_id" = "summary_project"."id"
          WHERE "blocker"."resolved_at" >= ${start} AND "blocker"."resolved_at" < ${end}) AS "blockers_resolved",
        ${eventKindCount("offered")} AS "handovers_offered",
        ${eventKindCount("acknowledged")} AS "handovers_acknowledged",
        ${eventKindCount("escalated")} AS "handovers_escalated",
        (SELECT COUNT(*) FROM "summary_project" INNER JOIN "milestone" ON "milestone"."project_id" = "summary_project"."id"
          WHERE "milestone"."verified_at" >= ${start} AND "milestone"."verified_at" < ${end}) AS "milestones_verified",
        (SELECT COUNT(*) FROM "summary_project" INNER JOIN "milestone" ON "milestone"."project_id" = "summary_project"."id"
          WHERE "milestone"."target_date" >= ${weekStart} AND "milestone"."target_date" <= ${weekEnd}
            AND "milestone"."status" IN ('active', 'verified')) AS "milestones_due"`,
    sql`WITH ${summaryProjects},
      "summary_freshness" AS (
        SELECT "summary_project"."id" AS "id", "summary_project"."name" AS "name",
          "summary_project"."update_cadence_days" AS "update_cadence_days",
          (SELECT MAX("project_update"."posted_at") FROM "project_update"
            WHERE "project_update"."project_id" = "summary_project"."id" AND "project_update"."status" = 'posted'
              AND ${withinWindow(sql`"project_update"."posted_at"`)}) AS "last_posted_at",
          (SELECT MAX("project_lifecycle_event"."created_at") FROM "project_lifecycle_event"
            WHERE "project_lifecycle_event"."project_id" = "summary_project"."id"
              AND "project_lifecycle_event"."to_lifecycle" = 'active'
              AND ${withinWindow(sql`"project_lifecycle_event"."created_at"`)}) AS "last_activated_at",
          "summary_project"."created_at" AS "created_at"
        FROM "summary_project"
        WHERE "summary_project"."lifecycle" = 'active' AND ${withinWindow(sql`"summary_project"."created_at"`)})
      SELECT "id", "name", "update_cadence_days", "last_posted_at", COUNT(*) OVER () AS "total"
      FROM "summary_freshness"
      WHERE max(COALESCE("last_posted_at", ''), COALESCE("last_activated_at", ''), "created_at")
        < strftime('%Y-%m-%dT%H:%M:%SZ', ${asOf}, '-' || "update_cadence_days" || ' days')
      ORDER BY "last_posted_at" ASC NULLS FIRST, "name" ASC, "id" ASC
      LIMIT ${WEEKLY_SUMMARY_STALE_PROJECTS_MAX}`,
  ]);
  const [counts] = countRows;
  if (counts === undefined) {
    throw new Error("weekly summary counts without a row");
  }
  const count = (value: number) => Number(value);
  return {
    ok: true,
    summary: {
      weekStart,
      weekEnd,
      timeZone: COORDINATION_TIME_ZONE,
      isCurrentWeek,
      computedAt,
      basis: WEEKLY_SUMMARY_BASIS,
      projectCount: count(counts.project_count),
      tasks: {
        completed: count(counts.tasks_completed),
        created: count(counts.tasks_created),
        dueInWeek: count(counts.tasks_due),
      },
      updates: { posted: count(counts.updates_posted) },
      blockers: { raised: count(counts.blockers_raised), resolved: count(counts.blockers_resolved) },
      handovers: {
        offered: count(counts.handovers_offered),
        acknowledged: count(counts.handovers_acknowledged),
        escalated: count(counts.handovers_escalated),
      },
      milestones: { verified: count(counts.milestones_verified), dueInWeek: count(counts.milestones_due) },
      staleProjects: {
        count: count(staleRows[0]?.total ?? 0),
        items: staleRows.map((row) => ({
          id: row.id,
          name: row.name,
          updateCadenceDays: row.update_cadence_days,
          lastPostedAt: row.last_posted_at,
        })),
      },
    },
  };
}
