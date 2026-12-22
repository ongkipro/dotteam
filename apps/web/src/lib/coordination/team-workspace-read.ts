import type { HandoverStatus, OrgRole, ProjectLifecycle } from "@dotteam/shared";
import {
  COORDINATION_TIME_ZONE,
  TEAM_WORKSPACE_HANDOVERS_MAX,
  TEAM_WORKSPACE_PROJECTS_MAX,
  TEAM_WORKSPACE_UPDATE_EXCERPT_MAX_LENGTH,
  TEAM_WORKSPACE_UPDATES_MAX,
  WORKLOAD_BASIS,
  WORKLOAD_CAPACITY,
  WORKLOAD_CAPACITY_LABEL,
  type TeamWorkspace,
  type TeamWorkspaceListItem,
  type WorkloadMember,
} from "@dotteam/shared/contracts/coordination";
import type { ProjectReportingMode } from "@dotteam/shared/contracts/projects";
import { epochMsToInstant, toWibCalendarDate } from "@dotteam/shared";
import { sql } from "drizzle-orm";
import { createDb } from "../../db/client";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import { loadProjectSnapshots } from "../projects/project-snapshot";
import { readScopedRows } from "./scoped-statements";
import { teamInScope } from "./team-scope-sql";

// Team Workspace reads (TASK-084, `domain.team-workspace`, UI-07, AC-01,
// AC-15, `B03-L2-01`). The `owner` reads every team; any other member reads
// only the teams they belong to (`teamInScope`), and an out-of-scope team
// reads like an absent one (404). Every project-derived section (projects,
// workload, handovers, updates) also passes the single TASK-050 predicate
// (`projectVisibility(scope)`) in SQL, so a member shared with another team
// never shows work from a project the reader cannot see. Workload counts open
// assigned tasks only: no hours, no capacity, no performance score
// (`WORKLOAD_BASIS`). Each statement re-checks the team scope, so a team
// removal between statements empties the sections instead of leaking them.

/** Project lifecycles listed in a workspace and counted as open work. */
const OPEN_PROJECT_LIFECYCLES_SQL = sql.raw(`('draft', 'active', 'on_hold')`);
/** Task statuses that count as open assigned work. */
const OPEN_TASK_STATUSES_SQL = sql.raw(`('backlog', 'ready', 'in_progress', 'in_review')`);
/** Handover statuses still in motion (not `closed` or `canceled`). */
const OPEN_HANDOVER_STATUSES_SQL = sql.raw(`('draft', 'offered', 'changes_requested', 'acknowledged')`);
const ELLIPSIS = "…";

interface TeamListRow {
  id: string;
  name: string;
  is_member: number;
  member_count: number;
  open_project_count: number;
}

/** Teams `scope` may open, by normalized name then id (one bounded read). */
export async function listTeamWorkspaces(d1: D1Database, scope: ActorScope): Promise<TeamWorkspaceListItem[]> {
  const [rows] = await readScopedRows<[TeamListRow[]]>(d1, [
    sql`SELECT "team"."id" AS "id", "team"."name" AS "name",
      EXISTS (SELECT 1 FROM "team_membership" AS "own" WHERE "own"."team_id" = "team"."id" AND "own"."user_id" = ${scope.userId}) AS "is_member",
      (SELECT COUNT(*) FROM "team_membership" AS "counted"
        INNER JOIN "member" AS "counted_member" ON "counted_member"."user_id" = "counted"."user_id" AND "counted_member"."status" = 'active'
        WHERE "counted"."team_id" = "team"."id") AS "member_count",
      (SELECT COUNT(*) FROM "project_team" AS "team_project"
        INNER JOIN "project" ON "project"."id" = "team_project"."project_id"
        WHERE "team_project"."team_id" = "team"."id" AND "project"."lifecycle" IN ${OPEN_PROJECT_LIFECYCLES_SQL}
          AND ${projectVisibility(scope)}) AS "open_project_count"
    FROM "team"
    WHERE ${teamInScope(scope, sql`"team"."id"`)}
    ORDER BY "team"."name_normalized" ASC, "team"."id" ASC`,
  ]);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    isMember: row.is_member === 1,
    memberCount: Number(row.member_count),
    openProjectCount: Number(row.open_project_count),
  }));
}

interface MemberRow {
  id: string;
  name: string;
  role: OrgRole;
}

interface ProjectRow {
  id: string;
  name: string;
  lifecycle: ProjectLifecycle;
  reportingMode: ProjectReportingMode;
  updateCadenceDays: number;
  createdAt: string;
  targetDate: string | null;
  updatedAt: string;
}

interface WorkloadRow {
  user_id: string;
  open_count: number;
  in_progress_count: number;
  in_review_count: number;
  overdue_count: number;
  project_count: number;
}

interface HandoverRow {
  id: string;
  title: string;
  status: HandoverStatus;
  project_id: string;
  project_name: string;
  sending_team_id: string;
  sending_team_name: string;
  receiving_team_id: string;
  receiving_team_name: string;
  custody_team_id: string;
  custody_team_name: string;
  offered_at: string | null;
  escalated_at: string | null;
  updated_at: string;
}

interface UpdateRow {
  id: string;
  project_id: string;
  project_name: string;
  author_id: string;
  author_name: string;
  period_start: string;
  period_end: string;
  summary_excerpt: string;
  posted_at: string;
}

function excerpt(text: string, maxLength: number): string {
  const display = text.replace(/\s+/g, " ").trim();
  return display.length <= maxLength ? display : `${display.slice(0, maxLength - ELLIPSIS.length)}${ELLIPSIS}`;
}

/**
 * One team's workspace for `scope`, or `null` when the team is absent or
 * outside the reader's team scope (the same 404).
 */
export async function findTeamWorkspace(
  d1: D1Database,
  scope: ActorScope,
  teamId: string,
  nowMs: number = Date.now(),
): Promise<TeamWorkspace | null> {
  const inScope = teamInScope(scope, sql`${teamId}`);
  const visible = projectVisibility(scope);
  const today = toWibCalendarDate(epochMsToInstant(nowMs));
  const [teamRows, memberRows, projectRows, workloadRows, handoverRows, updateRows] = await readScopedRows<
    [{ id: string; name: string; is_member: number }[], MemberRow[], ProjectRow[], WorkloadRow[], HandoverRow[], UpdateRow[]]
  >(d1, [
    sql`SELECT "team"."id" AS "id", "team"."name" AS "name",
        EXISTS (SELECT 1 FROM "team_membership" AS "own" WHERE "own"."team_id" = "team"."id" AND "own"."user_id" = ${scope.userId}) AS "is_member"
      FROM "team" WHERE "team"."id" = ${teamId} AND ${inScope}`,
    sql`SELECT "user"."id" AS "id", "user"."name" AS "name", "member"."role" AS "role"
      FROM "team_membership"
      INNER JOIN "member" ON "member"."user_id" = "team_membership"."user_id" AND "member"."status" = 'active'
      INNER JOIN "user" ON "user"."id" = "team_membership"."user_id"
      WHERE "team_membership"."team_id" = ${teamId} AND ${inScope}
      ORDER BY "user"."name" ASC, "user"."id" ASC`,
    sql`SELECT "project"."id" AS "id", "project"."name" AS "name", "project"."lifecycle" AS "lifecycle",
        "project"."reporting_mode" AS "reportingMode", "project"."update_cadence_days" AS "updateCadenceDays",
        "project"."created_at" AS "createdAt", "project"."target_date" AS "targetDate", "project"."updated_at" AS "updatedAt"
      FROM "project"
      INNER JOIN "project_team" AS "workspace_team" ON "workspace_team"."project_id" = "project"."id" AND "workspace_team"."team_id" = ${teamId}
      WHERE "project"."lifecycle" IN ${OPEN_PROJECT_LIFECYCLES_SQL} AND ${visible} AND ${inScope}
      ORDER BY "project"."updated_at" DESC, "project"."id" DESC
      LIMIT ${TEAM_WORKSPACE_PROJECTS_MAX + 1}`,
    sql`SELECT "task"."assignee_user_id" AS "user_id",
        COUNT(*) AS "open_count",
        SUM(CASE WHEN "task"."status" = 'in_progress' THEN 1 ELSE 0 END) AS "in_progress_count",
        SUM(CASE WHEN "task"."status" = 'in_review' THEN 1 ELSE 0 END) AS "in_review_count",
        SUM(CASE WHEN "task"."due_date" < ${today} THEN 1 ELSE 0 END) AS "overdue_count",
        COUNT(DISTINCT "task"."project_id") AS "project_count"
      FROM "task"
      INNER JOIN "team_membership" AS "workload_member"
        ON "workload_member"."user_id" = "task"."assignee_user_id" AND "workload_member"."team_id" = ${teamId}
      INNER JOIN "project" ON "project"."id" = "task"."project_id"
      WHERE "task"."status" IN ${OPEN_TASK_STATUSES_SQL} AND "project"."lifecycle" IN ${OPEN_PROJECT_LIFECYCLES_SQL}
        AND ${visible} AND ${inScope}
      GROUP BY "task"."assignee_user_id"`,
    sql`SELECT "handover"."id" AS "id", "handover"."title" AS "title", "handover"."status" AS "status",
        "project"."id" AS "project_id", "project"."name" AS "project_name",
        "sending"."id" AS "sending_team_id", "sending"."name" AS "sending_team_name",
        "receiving"."id" AS "receiving_team_id", "receiving"."name" AS "receiving_team_name",
        "custody"."id" AS "custody_team_id", "custody"."name" AS "custody_team_name",
        "handover"."offered_at" AS "offered_at", "handover"."escalated_at" AS "escalated_at", "handover"."updated_at" AS "updated_at"
      FROM "handover"
      INNER JOIN "project" ON "project"."id" = "handover"."project_id"
      INNER JOIN "team" AS "sending" ON "sending"."id" = "handover"."sending_team_id"
      INNER JOIN "team" AS "receiving" ON "receiving"."id" = "handover"."receiving_team_id"
      INNER JOIN "team" AS "custody" ON "custody"."id" = "handover"."custody_team_id"
      WHERE ("handover"."sending_team_id" = ${teamId} OR "handover"."receiving_team_id" = ${teamId})
        AND "handover"."status" IN ${OPEN_HANDOVER_STATUSES_SQL} AND ${visible} AND ${inScope}
      ORDER BY "handover"."updated_at" DESC, "handover"."id" DESC
      LIMIT ${TEAM_WORKSPACE_HANDOVERS_MAX + 1}`,
    sql`SELECT "project_update"."id" AS "id", "project"."id" AS "project_id", "project"."name" AS "project_name",
        "author"."id" AS "author_id", "author"."name" AS "author_name",
        "project_update"."period_start" AS "period_start", "project_update"."period_end" AS "period_end",
        substr("project_update"."summary", 1, ${TEAM_WORKSPACE_UPDATE_EXCERPT_MAX_LENGTH * 2}) AS "summary_excerpt",
        "project_update"."posted_at" AS "posted_at"
      FROM "project_update"
      INNER JOIN "project" ON "project"."id" = "project_update"."project_id"
      INNER JOIN "project_team" AS "update_team" ON "update_team"."project_id" = "project"."id" AND "update_team"."team_id" = ${teamId}
      INNER JOIN "user" AS "author" ON "author"."id" = "project_update"."author_user_id"
      WHERE "project_update"."status" = 'posted' AND ${visible} AND ${inScope}
      ORDER BY "project_update"."posted_at" DESC, "project_update"."id" DESC
      LIMIT ${TEAM_WORKSPACE_UPDATES_MAX}`,
  ]);
  const [teamRow] = teamRows;
  if (teamRow === undefined) {
    return null;
  }
  const listedProjects = projectRows.slice(0, TEAM_WORKSPACE_PROJECTS_MAX);
  const snapshots = await loadProjectSnapshots(createDb(d1), listedProjects, nowMs);
  const workloadByUser = new Map(workloadRows.map((row) => [row.user_id, row]));
  const workloadMembers: WorkloadMember[] = memberRows.map((memberRow) => {
    const row = workloadByUser.get(memberRow.id);
    return {
      user: { id: memberRow.id, name: memberRow.name },
      openTaskCount: Number(row?.open_count ?? 0),
      inProgressCount: Number(row?.in_progress_count ?? 0),
      inReviewCount: Number(row?.in_review_count ?? 0),
      overdueCount: Number(row?.overdue_count ?? 0),
      projectCount: Number(row?.project_count ?? 0),
    };
  });
  return {
    team: { id: teamRow.id, name: teamRow.name },
    isMember: teamRow.is_member === 1,
    members: memberRows.map((row) => ({ id: row.id, name: row.name, role: row.role })),
    projects: listedProjects.map((row) => {
      const snapshot = snapshots.get(row.id);
      if (snapshot === undefined) {
        throw new Error("workspace project without a snapshot");
      }
      return {
        id: row.id,
        name: row.name,
        lifecycle: row.lifecycle,
        reportingMode: row.reportingMode,
        targetDate: row.targetDate,
        updatedAt: row.updatedAt,
        health: snapshot.health,
        progress: snapshot.progress,
        nextMilestone: snapshot.nextMilestone,
      };
    }),
    projectsTruncated: projectRows.length > TEAM_WORKSPACE_PROJECTS_MAX,
    workload: {
      capacity: WORKLOAD_CAPACITY,
      capacityLabel: WORKLOAD_CAPACITY_LABEL,
      basis: WORKLOAD_BASIS,
      members: workloadMembers,
    },
    handovers: handoverRows.slice(0, TEAM_WORKSPACE_HANDOVERS_MAX).map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      project: { id: row.project_id, name: row.project_name },
      sendingTeam: { id: row.sending_team_id, name: row.sending_team_name },
      receivingTeam: { id: row.receiving_team_id, name: row.receiving_team_name },
      custodyTeam: { id: row.custody_team_id, name: row.custody_team_name },
      offeredAt: row.offered_at,
      escalatedAt: row.escalated_at,
      updatedAt: row.updated_at,
    })),
    handoversTruncated: handoverRows.length > TEAM_WORKSPACE_HANDOVERS_MAX,
    updates: updateRows.map((row) => ({
      id: row.id,
      project: { id: row.project_id, name: row.project_name },
      author: { id: row.author_id, name: row.author_name },
      periodStart: row.period_start,
      periodEnd: row.period_end,
      summaryExcerpt: excerpt(row.summary_excerpt, TEAM_WORKSPACE_UPDATE_EXCERPT_MAX_LENGTH),
      postedAt: row.posted_at,
    })),
    computedAt: epochMsToInstant(nowMs),
    today,
    timeZone: COORDINATION_TIME_ZONE,
  };
}
