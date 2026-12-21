import {
  UPDATE_REVISIONS_MAX,
  type ProjectUpdate,
  type ProjectUpdateDetail,
  type ProjectUpdateStatus,
} from "@dotteam/shared/contracts/updates";
import { and, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import { project, projectUpdate, projectUpdateRevision, projectUpdateTask, task, user } from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";

// Project update reads (TASK-064, `domain.updates`, `B02-L2-15`). Every query
// joins the unaliased `project` table through the single TASK-050
// `projectVisibility(scope)` predicate, and an update is readable when it is
// `posted`, or a draft of the reader (drafts are private to their author). A
// hidden project, another author's draft and an absent id read alike. Rows
// are built from an explicit field allowlist: people carry an id and a
// display name, never an email; completed tasks are joined live from `task`
// (always the update's own project, so visible with it).

/** Cursor bindings of the update lists (`api.pagination`). */
export const PROJECT_UPDATE_LIST_RESOURCE = "project_updates";
export const UPDATE_FEED_RESOURCE = "updates";
export const POSTED_UPDATE_SORT = "posted_at:desc,id:desc";
export const DRAFT_UPDATE_SORT = "created_at:desc,id:desc";

const author = alias(user, "update_author");

/** Completed tasks of the current `project_update` row as a JSON array, one statement per page. */
const completedTasksJsonSql = sql<string>`(SELECT json_group_array(json_object('id', ${task.id}, 'title', ${task.title}, 'status', ${task.status})) FROM ${projectUpdateTask} INNER JOIN ${task} ON ${task.id} = ${projectUpdateTask.taskId} WHERE ${projectUpdateTask.projectUpdateId} = ${projectUpdate.id})`;

const revisionCountSql = sql<number>`(SELECT count(*) FROM ${projectUpdateRevision} WHERE ${projectUpdateRevision.projectUpdateId} = ${projectUpdate.id})`;

const updateColumns = {
  id: projectUpdate.id,
  projectId: projectUpdate.projectId,
  projectName: project.name,
  authorId: projectUpdate.authorUserId,
  // Aliased: D1 batch results are keyed by column name, and an unaliased
  // `name` would collide with `project.name` and shift every later column.
  authorName: sql<string>`${author.name}`.as("update_author_name"),
  status: projectUpdate.status,
  periodStart: projectUpdate.periodStart,
  periodEnd: projectUpdate.periodEnd,
  summary: projectUpdate.summary,
  activeWork: projectUpdate.activeWork,
  nextSteps: projectUpdate.nextSteps,
  completedTasksJson: completedTasksJsonSql.as("completed_tasks_json"),
  postedAt: projectUpdate.postedAt,
  amendedAt: projectUpdate.amendedAt,
  revisionCount: revisionCountSql.as("revision_count"),
  createdAt: projectUpdate.createdAt,
  updatedAt: projectUpdate.updatedAt,
  version: projectUpdate.version,
};

interface UpdateRow {
  id: string;
  projectId: string;
  projectName: string;
  authorId: string;
  authorName: string;
  status: ProjectUpdateStatus;
  periodStart: string;
  periodEnd: string;
  summary: string;
  activeWork: string;
  nextSteps: string;
  completedTasksJson: string;
  postedAt: string | null;
  amendedAt: string | null;
  revisionCount: number;
  createdAt: string;
  updatedAt: string;
  version: number;
}

function byTitleThenId(left: { id: string; title: string }, right: { id: string; title: string }): number {
  if (left.title !== right.title) {
    return left.title < right.title ? -1 : 1;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function toUpdate(row: UpdateRow): ProjectUpdate {
  const completedTasks = (JSON.parse(row.completedTasksJson) as ProjectUpdate["completedTasks"]).toSorted(
    byTitleThenId,
  );
  return {
    id: row.id,
    project: { id: row.projectId, name: row.projectName },
    author: { id: row.authorId, name: row.authorName },
    status: row.status,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    summary: row.summary,
    activeWork: row.activeWork,
    nextSteps: row.nextSteps,
    completedTasks,
    postedAt: row.postedAt,
    amendedAt: row.amendedAt,
    revisionCount: row.revisionCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    version: row.version,
  };
}

/** Posted, or a draft of the reader; always under the project predicate. */
function readableUpdate(scope: ActorScope): SQL {
  return and(
    projectVisibility(scope),
    or(eq(projectUpdate.status, "posted"), eq(projectUpdate.authorUserId, scope.userId)),
  ) as SQL;
}

function selectReadableUpdates(db: DotteamDb, scope: ActorScope, conditions: (SQL | undefined)[]) {
  return db
    .select(updateColumns)
    .from(projectUpdate)
    .innerJoin(project, eq(project.id, projectUpdate.projectId))
    .innerJoin(author, eq(author.id, projectUpdate.authorUserId))
    .where(and(readableUpdate(scope), ...conditions));
}

/** Whether the scope sees `projectId`; a hidden and an absent project are both `false`. */
export async function isUpdateProjectVisible(db: DotteamDb, scope: ActorScope, projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: project.id })
    .from(project)
    .where(and(eq(project.id, projectId), projectVisibility(scope)))
    .limit(1);
  return row !== undefined;
}

/** The fields an update command needs to decide authority and build its guarded write. */
export interface UpdateForCommand {
  id: string;
  projectId: string;
  authorUserId: string;
  status: ProjectUpdateStatus;
  periodStart: string;
  periodEnd: string;
  postedAt: string | null;
  amendedAt: string | null;
  version: number;
  /** Referenced completed task ids, sorted. */
  completedTaskIds: string[];
}

/** One update the scope may read now (posted, or its own draft), or `null` alike for hidden and absent. */
export async function loadUpdateForCommand(
  db: DotteamDb,
  scope: ActorScope,
  updateId: string,
): Promise<UpdateForCommand | null> {
  const [rows, taskRows] = await db.batch([
    db
      .select({
        id: projectUpdate.id,
        projectId: projectUpdate.projectId,
        authorUserId: projectUpdate.authorUserId,
        status: projectUpdate.status,
        periodStart: projectUpdate.periodStart,
        periodEnd: projectUpdate.periodEnd,
        postedAt: projectUpdate.postedAt,
        amendedAt: projectUpdate.amendedAt,
        version: projectUpdate.version,
      })
      .from(projectUpdate)
      .innerJoin(project, eq(project.id, projectUpdate.projectId))
      .where(and(eq(projectUpdate.id, updateId), readableUpdate(scope)))
      .limit(1),
    db
      .select({ taskId: projectUpdateTask.taskId })
      .from(projectUpdateTask)
      .where(eq(projectUpdateTask.projectUpdateId, updateId))
      .orderBy(projectUpdateTask.taskId),
  ]);
  const [row] = rows;
  return row === undefined ? null : { ...row, completedTaskIds: taskRows.map(({ taskId }) => taskId) };
}

/** One update with its newest revisions, or `null` for a hidden, another author's draft or an absent id. */
export async function findUpdateDetail(
  db: DotteamDb,
  scope: ActorScope,
  updateId: string,
): Promise<ProjectUpdateDetail | null> {
  const [rows, revisionRows] = await db.batch([
    selectReadableUpdates(db, scope, [eq(projectUpdate.id, updateId)]).limit(1),
    db
      .select({
        revisionNumber: projectUpdateRevision.revisionNumber,
        periodStart: projectUpdateRevision.periodStart,
        periodEnd: projectUpdateRevision.periodEnd,
        summary: projectUpdateRevision.summary,
        activeWork: projectUpdateRevision.activeWork,
        nextSteps: projectUpdateRevision.nextSteps,
        createdAt: projectUpdateRevision.createdAt,
      })
      .from(projectUpdateRevision)
      .where(eq(projectUpdateRevision.projectUpdateId, updateId))
      .orderBy(desc(projectUpdateRevision.revisionNumber))
      .limit(UPDATE_REVISIONS_MAX),
  ]);
  const [row] = rows;
  // Revisions are read in the same snapshot, but only returned with a readable update.
  return row === undefined ? null : { ...toUpdate(row), revisions: revisionRows };
}

export interface UpdateListRequest {
  /** One project's updates; all visible projects when absent. */
  projectId?: string;
  /** `posted`: every posted update; `draft`: only the reader's own drafts. */
  status: ProjectUpdateStatus;
  /** Where the previous page ended (`posted_at` or `created_at`, then id). */
  after: (CursorPosition & { sortValue: string }) | null;
  fetchLimit: number;
}

/** Up to `fetchLimit` readable updates, newest first, after the cursor. */
export async function listUpdates(db: DotteamDb, scope: ActorScope, request: UpdateListRequest): Promise<ProjectUpdate[]> {
  const sortColumn = request.status === "posted" ? projectUpdate.postedAt : projectUpdate.createdAt;
  const { after } = request;
  const rows = await selectReadableUpdates(db, scope, [
    request.projectId === undefined ? undefined : eq(projectUpdate.projectId, request.projectId),
    request.status === "posted"
      ? eq(projectUpdate.status, "posted")
      : and(eq(projectUpdate.status, "draft"), eq(projectUpdate.authorUserId, scope.userId)),
    after === null
      ? undefined
      : or(lt(sortColumn, after.sortValue), and(eq(sortColumn, after.sortValue), lt(projectUpdate.id, after.id))),
  ])
    .orderBy(desc(sortColumn), desc(projectUpdate.id))
    .limit(request.fetchLimit);
  return rows.map(toUpdate);
}

/** Cursor position of a list row: `postedAt` for posted updates, `createdAt` for drafts. */
export function updatePosition(update: ProjectUpdate): CursorPosition {
  return { sortValue: update.status === "posted" ? (update.postedAt ?? update.createdAt) : update.createdAt, id: update.id };
}

/** Which of `taskIds` are tasks of `projectId`; the caller has already checked the project. */
export async function tasksOfProject(
  db: DotteamDb,
  projectId: string,
  taskIds: readonly string[],
): Promise<Set<string>> {
  if (taskIds.length === 0) {
    return new Set();
  }
  const rows = await db
    .select({ id: task.id })
    .from(task)
    .where(
      and(
        eq(task.projectId, projectId),
        sql`${task.id} IN (SELECT "value" FROM json_each(${JSON.stringify(taskIds)}))`,
      ),
    );
  return new Set(rows.map(({ id }) => id));
}
