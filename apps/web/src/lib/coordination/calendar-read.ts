import type { TaskStatus } from "@dotteam/shared";
import {
  CALENDAR_ITEMS_MAX,
  COORDINATION_TIME_ZONE,
  type CalendarItem,
  type CalendarQuery,
  type CalendarResponse,
} from "@dotteam/shared/contracts/coordination";
import type { MilestoneStatus } from "@dotteam/shared/contracts/milestones";
import { epochMsToInstant, toWibCalendarDate } from "@dotteam/shared";
import { sql, type SQL } from "drizzle-orm";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import { readScopedRows } from "./scoped-statements";
import { teamInScope } from "./team-scope-sql";

// Calendar read (TASK-084, `domain.calendar`, `B03-L2-13`, DEC-013): a
// read-only WIB agenda derived on each request from the source dates, with no
// calendar table: visible tasks by `due_date` (not `canceled`) and visible
// milestones by `target_date` (`active` or `verified`), on projects that are
// not `canceled`. Both dates are stored as WIB calendar dates, so an item
// falls on exactly its stored date. Each arm passes the single TASK-050
// predicate (`projectVisibility(scope)`) in SQL; a hidden `projectId` and a
// `teamId` outside the reader's team scope match nothing. Bound parameters
// are fixed per statement (at most 17), far below the D1 limit of 100.

interface CalendarRow {
  kind: "task" | "milestone";
  id: string;
  title: string;
  date: string;
  status: string;
  project_id: string;
  project_name: string;
  assignee_id: string | null;
  assignee_name: string | null;
}

/** Project filters shared by both arms over the unaliased `project` row. */
function projectFilters(scope: ActorScope, query: CalendarQuery): SQL {
  const conditions: SQL[] = [projectVisibility(scope), sql`"project"."lifecycle" <> 'canceled'`];
  if (query.projectId !== undefined) {
    conditions.push(sql`"project"."id" = ${query.projectId}`);
  }
  if (query.teamId !== undefined) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM "project_team" AS "calendar_team" WHERE "calendar_team"."project_id" = "project"."id" AND "calendar_team"."team_id" = ${query.teamId})`,
      teamInScope(scope, sql`${query.teamId}`),
    );
  }
  return sql.join(conditions, sql` AND `);
}

/** Items between `from` and `to` (inclusive WIB dates), by date, kind, id; at most `CALENDAR_ITEMS_MAX`. */
export async function readCalendar(
  d1: D1Database,
  scope: ActorScope,
  query: CalendarQuery,
  nowMs: number = Date.now(),
): Promise<CalendarResponse["calendar"]> {
  const [rows] = await readScopedRows<[CalendarRow[]]>(d1, [
    sql`SELECT 'task' AS "kind", "task"."id" AS "id", "task"."title" AS "title",
      "task"."due_date" AS "date", "task"."status" AS "status", "project"."id" AS "project_id", "project"."name" AS "project_name",
      "assignee"."id" AS "assignee_id", "assignee"."name" AS "assignee_name"
    FROM "task"
    INNER JOIN "project" ON "project"."id" = "task"."project_id"
    LEFT JOIN "user" AS "assignee" ON "assignee"."id" = "task"."assignee_user_id"
    WHERE "task"."due_date" >= ${query.from} AND "task"."due_date" <= ${query.to} AND "task"."status" <> 'canceled'
      AND ${projectFilters(scope, query)}
    UNION ALL
    SELECT 'milestone', "milestone"."id", "milestone"."name", "milestone"."target_date", "milestone"."status",
      "project"."id", "project"."name", NULL, NULL
    FROM "milestone"
    INNER JOIN "project" ON "project"."id" = "milestone"."project_id"
    WHERE "milestone"."target_date" >= ${query.from} AND "milestone"."target_date" <= ${query.to}
      AND "milestone"."status" IN ('active', 'verified')
      AND ${projectFilters(scope, query)}
    ORDER BY "date" ASC, "kind" ASC, "id" ASC
    LIMIT ${CALENDAR_ITEMS_MAX + 1}`,
  ]);
  const items: CalendarItem[] = rows.slice(0, CALENDAR_ITEMS_MAX).map((row) => {
    const base = { id: row.id, title: row.title, date: row.date, project: { id: row.project_id, name: row.project_name } };
    return row.kind === "task"
      ? {
          ...base,
          kind: "task",
          status: row.status as TaskStatus,
          assignee: row.assignee_id === null ? null : { id: row.assignee_id, name: row.assignee_name ?? "" },
        }
      : { ...base, kind: "milestone", status: row.status as MilestoneStatus };
  });
  return {
    from: query.from,
    to: query.to,
    today: toWibCalendarDate(epochMsToInstant(nowMs)),
    timeZone: COORDINATION_TIME_ZONE,
    items,
    truncated: rows.length > CALENDAR_ITEMS_MAX,
  };
}
