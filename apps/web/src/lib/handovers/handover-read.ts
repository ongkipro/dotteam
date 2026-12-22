import type { HandoverStatus, ProjectLifecycle } from "@dotteam/shared";
import type {
  Handover,
  HandoverDetail,
  HandoverEventKind,
  HandoverListQuery,
} from "@dotteam/shared/contracts/handovers";
import { and, asc, desc, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import {
  handover,
  handoverEvent,
  handoverTask,
  member,
  project,
  projectTeam,
  task,
  team,
  teamMembership,
  user,
} from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import { activeMemberSeesProjectSql, visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";
import { handoverAllowedActions } from "./handover-authority";

// Handover reads (TASK-082, `domain.handovers`, AC-04, AC-14). Every query
// joins the unaliased `project` table and filters it through the single
// TASK-050 `projectVisibility(scope)` predicate, so a handover is visible
// exactly when its project is, and a hidden handover or project reads like an
// absent one (404). Rows are built from an explicit field allowlist; people
// and teams carry an id and a display name, never an email. `allowedActions`
// is computed for the reading scope from the row and its project lifecycle.
// Recipients of a handover notification are resolved here too, in one
// statement that re-reads each candidate's status, role, teams and project
// visibility (`project-visibility-sql.ts`).

/** Cursor binding of the project handover list (`api.pagination`). */
export const HANDOVER_LIST_RESOURCE = "project-handovers";
export const HANDOVER_LIST_SORT = "created_at:desc,id:desc";

const sendingTeam = alias(team, "handover_sending_team");
const receivingTeam = alias(team, "handover_receiving_team");
const custodyTeam = alias(team, "handover_custody_team");
const creatorUser = alias(user, "handover_creator_user");

const taskCountSql = sql<number>`(SELECT COUNT(*) FROM ${handoverTask} WHERE ${handoverTask.handoverId} = ${handover.id})`;

// Team and user names share the column name `name`: each is aliased so a
// batched row (keyed by column name) never mixes them up (B03-L1-10).
const handoverColumns = {
  id: handover.id,
  projectId: handover.projectId,
  title: handover.title,
  status: handover.status,
  sendingTeamId: handover.sendingTeamId,
  sendingTeamName: sql<string>`${sendingTeam.name}`.as("sending_team_name"),
  receivingTeamId: handover.receivingTeamId,
  receivingTeamName: sql<string>`${receivingTeam.name}`.as("receiving_team_name"),
  custodyTeamId: handover.custodyTeamId,
  custodyTeamName: sql<string>`${custodyTeam.name}`.as("custody_team_name"),
  deliverables: handover.deliverables,
  acceptanceCriteria: handover.acceptanceCriteria,
  pendingItems: handover.pendingItems,
  createdByUserId: handover.createdByUserId,
  createdByName: sql<string>`${creatorUser.name}`.as("creator_name"),
  offeredAt: handover.offeredAt,
  acknowledgedAt: handover.acknowledgedAt,
  escalatedAt: handover.escalatedAt,
  taskCount: taskCountSql.as("task_count"),
  createdAt: handover.createdAt,
  updatedAt: handover.updatedAt,
  version: handover.version,
  projectLifecycle: project.lifecycle,
};

interface HandoverRow {
  id: string;
  projectId: string;
  title: string;
  status: HandoverStatus;
  sendingTeamId: string;
  sendingTeamName: string;
  receivingTeamId: string;
  receivingTeamName: string;
  custodyTeamId: string;
  custodyTeamName: string;
  deliverables: string;
  acceptanceCriteria: string;
  pendingItems: string;
  createdByUserId: string;
  createdByName: string;
  offeredAt: string | null;
  acknowledgedAt: string | null;
  escalatedAt: string | null;
  taskCount: number;
  createdAt: string;
  updatedAt: string;
  version: number;
  projectLifecycle: ProjectLifecycle;
}

function toHandover(scope: ActorScope, row: HandoverRow): Handover {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    status: row.status,
    sendingTeam: { id: row.sendingTeamId, name: row.sendingTeamName },
    receivingTeam: { id: row.receivingTeamId, name: row.receivingTeamName },
    custodyTeam: { id: row.custodyTeamId, name: row.custodyTeamName },
    deliverables: row.deliverables,
    acceptanceCriteria: row.acceptanceCriteria,
    pendingItems: row.pendingItems,
    createdBy: { id: row.createdByUserId, name: row.createdByName },
    offeredAt: row.offeredAt,
    acknowledgedAt: row.acknowledgedAt,
    escalatedAt: row.escalatedAt,
    taskCount: Number(row.taskCount),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    version: row.version,
    allowedActions: handoverAllowedActions(scope, row),
  };
}

/** The handover rows joined with their project, teams and creator, under the predicate. */
function selectVisibleHandovers(db: DotteamDb, scope: ActorScope, conditions: SQL[]) {
  return db
    .select(handoverColumns)
    .from(handover)
    .innerJoin(project, eq(project.id, handover.projectId))
    .innerJoin(sendingTeam, eq(sendingTeam.id, handover.sendingTeamId))
    .innerJoin(receivingTeam, eq(receivingTeam.id, handover.receivingTeamId))
    .innerJoin(custodyTeam, eq(custodyTeam.id, handover.custodyTeamId))
    .innerJoin(creatorUser, eq(creatorUser.id, handover.createdByUserId))
    .where(and(projectVisibility(scope), ...conditions));
}

/** The fields a handover command needs to decide authority and build its guarded write. */
export interface VisibleHandover {
  id: string;
  projectId: string;
  projectLifecycle: ProjectLifecycle;
  status: HandoverStatus;
  sendingTeamId: string;
  receivingTeamId: string;
  createdByUserId: string;
  version: number;
  /** Linked task ids, ascending. */
  taskIds: string[];
}

/** One handover the scope may see with its linked task ids, or `null` for a hidden and an absent id alike. */
export async function loadVisibleHandover(
  db: DotteamDb,
  scope: ActorScope,
  handoverId: string,
): Promise<VisibleHandover | null> {
  const [rows, links] = await db.batch([
    db
      .select({
        id: handover.id,
        projectId: handover.projectId,
        projectLifecycle: project.lifecycle,
        status: handover.status,
        sendingTeamId: handover.sendingTeamId,
        receivingTeamId: handover.receivingTeamId,
        createdByUserId: handover.createdByUserId,
        version: handover.version,
      })
      .from(handover)
      .innerJoin(project, eq(project.id, handover.projectId))
      .where(and(eq(handover.id, handoverId), projectVisibility(scope)))
      .limit(1),
    db
      .select({ taskId: handoverTask.taskId })
      .from(handoverTask)
      .where(eq(handoverTask.handoverId, handoverId))
      .orderBy(asc(handoverTask.taskId)),
  ]);
  const [row] = rows;
  return row === undefined ? null : { ...row, taskIds: links.map((link) => link.taskId) };
}

/**
 * One visible handover with its linked tasks (by title, then id) and its
 * event log (oldest first, ties by id), read in one `batch()` (one SQLite
 * snapshot); `null` for a hidden and an absent id alike. Tasks and events
 * are read only when the handover row is visible (the same predicate).
 */
export async function findHandoverDetail(
  db: DotteamDb,
  scope: ActorScope,
  handoverId: string,
): Promise<HandoverDetail | null> {
  const eventActor = alias(user, "handover_event_actor");
  const visibleHandoverIds = db
    .select({ id: handover.id })
    .from(handover)
    .innerJoin(project, eq(project.id, handover.projectId))
    .where(and(eq(handover.id, handoverId), projectVisibility(scope)));
  const [rows, taskRows, eventRows] = await db.batch([
    selectVisibleHandovers(db, scope, [eq(handover.id, handoverId)]).limit(1),
    db
      .select({ id: task.id, title: task.title, status: task.status })
      .from(handoverTask)
      .innerJoin(task, eq(task.id, handoverTask.taskId))
      .where(inArray(handoverTask.handoverId, visibleHandoverIds))
      .orderBy(asc(task.title), asc(task.id)),
    db
      .select({
        id: handoverEvent.id,
        kind: handoverEvent.kind,
        actorUserId: handoverEvent.actorUserId,
        actorName: sql<string | null>`${eventActor.name}`.as("event_actor_name"),
        reason: handoverEvent.reason,
        createdAt: handoverEvent.createdAt,
      })
      .from(handoverEvent)
      .leftJoin(eventActor, eq(eventActor.id, handoverEvent.actorUserId))
      .where(inArray(handoverEvent.handoverId, visibleHandoverIds))
      // Insert-only log: `rowid` follows commit order within one second (as `task_activity`).
      .orderBy(asc(handoverEvent.createdAt), asc(sql`"handover_event"."rowid"`)),
  ]);
  const [row] = rows;
  if (row === undefined) {
    return null;
  }
  return {
    ...toHandover(scope, row),
    tasks: taskRows,
    events: eventRows.map((event) => ({
      id: event.id,
      kind: event.kind as HandoverEventKind,
      actor: event.actorUserId === null ? null : { id: event.actorUserId, name: event.actorName ?? "" },
      reason: event.reason,
      createdAt: event.createdAt,
    })),
  };
}

/** Keyset condition for `created_at` desc, `id` desc after the cursor row. */
function afterCondition(after: CursorPosition & { sortValue: string }): SQL {
  return or(
    lt(handover.createdAt, after.sortValue),
    and(eq(handover.createdAt, after.sortValue), lt(handover.id, after.id)),
  ) as SQL;
}

/**
 * Up to `fetchLimit` handovers of one project the scope sees, newest first
 * (`created_at` desc, then id desc), after `after` when set. The caller
 * answers a project the scope does not see with 404 first; the predicate
 * here still applies, so a hidden project never lists a row.
 */
export async function listProjectHandovers(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  query: HandoverListQuery,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<Handover[]> {
  const conditions: SQL[] = [eq(handover.projectId, projectId)];
  if (query.status !== undefined) {
    conditions.push(eq(handover.status, query.status));
  }
  if (page.after !== null) {
    conditions.push(afterCondition(page.after));
  }
  const rows = await selectVisibleHandovers(db, scope, conditions)
    .orderBy(desc(handover.createdAt), desc(handover.id))
    .limit(page.fetchLimit);
  return rows.map((row) => toHandover(scope, row));
}

/** The visible project a handover is created in, or `null` for a hidden and an absent project alike. */
export interface HandoverProject {
  id: string;
  lifecycle: ProjectLifecycle;
  /** Teams participating in the project, ascending. */
  teamIds: string[];
}

export async function loadHandoverProject(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
): Promise<HandoverProject | null> {
  const [rows, teams] = await db.batch([
    db
      .select({ id: project.id, lifecycle: project.lifecycle })
      .from(project)
      .where(and(eq(project.id, projectId), projectVisibility(scope)))
      .limit(1),
    db
      .select({ teamId: projectTeam.teamId })
      .from(projectTeam)
      .where(eq(projectTeam.projectId, projectId))
      .orderBy(asc(projectTeam.teamId)),
  ]);
  const [row] = rows;
  return row === undefined ? null : { ...row, teamIds: teams.map((item) => item.teamId) };
}

/** Which of `taskIds` belong to `projectId` (a missing task belongs to none). */
export async function tasksInProject(db: DotteamDb, projectId: string, taskIds: readonly string[]): Promise<Set<string>> {
  if (taskIds.length === 0) {
    return new Set();
  }
  const rows = await db
    .select({ id: task.id })
    .from(task)
    .where(and(eq(task.projectId, projectId), inArray(task.id, [...taskIds])));
  return new Set(rows.map((row) => row.id));
}

/** Upper bound of recipients of one handover notification, inside the guard's child budget. */
export const HANDOVER_NOTIFICATION_RECIPIENTS_MAX = 40;

/**
 * Recipients of a handover notification, read now in one statement: the
 * active `Director`/`CTO` members of `leaderTeamId`, or the active `owner`
 * when that team has none, plus `alsoUserId` (the creator) when given; each
 * an active member who sees `projectId` now (the TASK-050 predicate). Sorted
 * by user id, at most `HANDOVER_NOTIFICATION_RECIPIENTS_MAX`. The caller drops
 * the actor (`notificationChildren`).
 */
export async function handoverNotificationRecipients(
  db: DotteamDb,
  input: { projectId: string; leaderTeamId: string; alsoUserId: string | null },
): Promise<string[]> {
  const seesProject = visibilitySqlToDrizzle(
    activeMemberSeesProjectSql(
      { sql: `"member"."user_id"`, params: [] },
      { sql: "?", params: [input.projectId] },
      "recipient",
    ),
  );
  const leadsTeam = sql<number>`(${member.role} IN ('director', 'cto') AND EXISTS (SELECT 1 FROM ${teamMembership} WHERE ${teamMembership.teamId} = ${input.leaderTeamId} AND ${teamMembership.userId} = ${member.userId}))`;
  const rows = await db
    .select({ userId: member.userId, role: member.role, leadsTeam: leadsTeam.as("leads_team") })
    .from(member)
    .where(
      and(
        eq(member.status, "active"),
        or(leadsTeam, eq(member.role, "owner"), input.alsoUserId === null ? undefined : eq(member.userId, input.alsoUserId)),
        seesProject,
      ),
    )
    .orderBy(asc(member.userId));
  const leaders = rows.filter((row) => Number(row.leadsTeam) === 1).map((row) => row.userId);
  const recipients = leaders.length > 0 ? leaders : rows.filter((row) => row.role === "owner").map((row) => row.userId);
  if (input.alsoUserId !== null && rows.some((row) => row.userId === input.alsoUserId)) {
    recipients.push(input.alsoUserId);
  }
  return [...new Set(recipients)].slice(0, HANDOVER_NOTIFICATION_RECIPIENTS_MAX);
}
