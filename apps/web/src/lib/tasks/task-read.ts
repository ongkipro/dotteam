import type { ProjectLifecycle, TaskStatus } from "@dotteam/shared";
import type {
  TaskActivityItem,
  TaskBlockerSummary,
  TaskChecklistItem,
  TaskDetail,
  TaskEvidenceItem,
  TaskEvidenceProvenance,
  TaskListItem,
  TaskPerson,
  TaskPriority,
} from "@dotteam/shared/contracts/tasks";
import { and, asc, desc, eq, gt, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import {
  blocker,
  fileObject,
  fileRevision,
  member,
  project,
  projectTeam,
  task,
  taskActivity,
  taskChecklistItem,
  taskEvidence,
  taskEvidenceProvenance,
  teamMembership,
  user,
} from "../../db/schema";
import type { CursorPosition, CursorSortValue } from "../api/cursor";
import { canRaiseBlocker } from "../blockers/blocker-authority";
import { githubRepositoryUrl } from "../integrations/github-url";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import { taskAllowedActions } from "./task-authority";
import { findTaskMilestoneLink, listTaskDependencyLinks } from "./task-dependency-read";

// Task reads (TASK-060, `domain.tasks`, AC-14): the project task list, the
// task detail, the task activity and the project people picker. Every query
// filters the unaliased `project` table through the single TASK-050
// `projectVisibility(scope)` predicate, so a hidden task or project and an
// absent one look the same (`null`, the route's 404), and every response row
// is built from an explicit field allowlist (never a whole-row select, never
// an email).

/** Cursor binding of the project task list (`api.pagination`, `B02-L1-06`). */
export const TASK_LIST_RESOURCE = "tasks";
/** Priority (P0 first), due date with undated tasks last, then `id`. */
export const TASK_LIST_SORT = "priority:asc,due_date:asc:nulls_last,id:asc";
export const TASK_ACTIVITY_RESOURCE = "task-activity";
export const TASK_ACTIVITY_SORT = "created_at:desc,rowid:desc";
export const PROJECT_PEOPLE_RESOURCE = "project-people";
export const PROJECT_PEOPLE_SORT = "name:asc,id:asc";

/** List filters as applied; `q` is already `normalizeName()`d and non-empty, `status` canonical. */
export interface TaskListFilters {
  status?: readonly TaskStatus[];
  assigneeUserId?: string;
  priority?: TaskPriority;
  q?: string;
}

/** Where the previous task page ended: its sort tuple and `id`. */
export interface TaskListAfter {
  priority: number;
  dueDate: string | null;
  id: string;
}

/** The signed sort tuple of a task row: `[priority, dueDate]`. */
export function taskListSortValue(row: { priority: number; dueDate: string | null }): CursorSortValue {
  return [row.priority, row.dueDate];
}

/**
 * Reads a verified task-list cursor position; `null` when its sort value is
 * not a `[priority, dueDate]` tuple (a cursor is only ever signed with one).
 */
export function taskListAfter(position: CursorPosition): TaskListAfter | null {
  const { sortValue, id } = position;
  if (!Array.isArray(sortValue) || sortValue.length !== 2) {
    return null;
  }
  const [priority, dueDate] = sortValue as readonly unknown[];
  if (typeof priority !== "number" || !Number.isInteger(priority) || (dueDate !== null && typeof dueDate !== "string")) {
    return null;
  }
  return { priority, dueDate, id };
}

const assigneeUser = alias(user, "assignee_user");
const reviewerUser = alias(user, "reviewer_user");
const creatorUser = alias(user, "creator_user");

/** 1 when the task is not terminal and has an unresolved blocker (`isTaskBlocked`). */
const blockedSql = sql<number>`(${task.status} NOT IN ('done', 'canceled') AND EXISTS (SELECT 1 FROM ${blocker} WHERE ${blocker.taskId} = ${task.id} AND ${blocker.status} <> 'resolved'))`;

/** 1 when the task has an assignee who is no longer an active member (`B02-L2-04`). */
const needsReassignmentSql = sql<number>`(${task.assigneeUserId} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${member} WHERE ${member.userId} = ${task.assigneeUserId} AND ${member.status} = 'active'))`;

const listColumns = {
  id: task.id,
  projectId: task.projectId,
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

interface ListRow {
  id: string;
  projectId: string;
  title: string;
  status: TaskStatus;
  priority: number;
  assigneeId: string | null;
  assigneeName: string | null;
  reviewerId: string | null;
  reviewerName: string | null;
  startDate: string | null;
  dueDate: string | null;
  blocked: number;
  needsReassignment: number;
  updatedAt: string;
  version: number;
}

function person(id: string | null, name: string | null): TaskPerson | null {
  return id === null ? null : { id, name: name ?? "" };
}

function toListItem(row: ListRow): TaskListItem {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    status: row.status,
    priority: row.priority as TaskPriority,
    assignee: person(row.assigneeId, row.assigneeName),
    reviewer: person(row.reviewerId, row.reviewerName),
    startDate: row.startDate,
    dueDate: row.dueDate,
    blocked: Number(row.blocked) === 1,
    needsReassignment: Number(row.needsReassignment) === 1,
    updatedAt: row.updatedAt,
    version: row.version,
  };
}

function visibleProjectQuery(db: DotteamDb, scope: ActorScope, projectId: string) {
  return db
    .select({ id: project.id, lifecycle: project.lifecycle })
    .from(project)
    .where(and(eq(project.id, projectId), projectVisibility(scope)))
    .limit(1);
}

function filterConditions(filters: TaskListFilters): SQL[] {
  const conditions: SQL[] = [];
  if (filters.status !== undefined && filters.status.length > 0) {
    conditions.push(inArray(task.status, [...filters.status]));
  }
  if (filters.assigneeUserId !== undefined) {
    conditions.push(eq(task.assigneeUserId, filters.assigneeUserId));
  }
  if (filters.priority !== undefined) {
    conditions.push(eq(task.priority, filters.priority));
  }
  if (filters.q !== undefined) {
    // `instr` over the stored normalized title inside one project: no LIKE
    // pattern, so no wildcard escaping and no D1 LIKE-pattern length limit.
    conditions.push(sql`instr(${task.titleNormalized}, ${filters.q}) > 0`);
  }
  return conditions;
}

/** Keyset condition for priority asc, due date asc with NULL last, `id` asc after the cursor row. */
function afterCondition(after: TaskListAfter): SQL {
  if (after.dueDate === null) {
    return sql`(${task.priority} > ${after.priority} OR (${task.priority} = ${after.priority} AND ${task.dueDate} IS NULL AND ${task.id} > ${after.id}))`;
  }
  return sql`(${task.priority} > ${after.priority} OR (${task.priority} = ${after.priority} AND (${task.dueDate} IS NULL OR ${task.dueDate} > ${after.dueDate} OR (${task.dueDate} = ${after.dueDate} AND ${task.id} > ${after.id}))))`;
}

/**
 * The task page query of `listProjectTasks`, exposed so the index-plan test
 * reads the exact SQL the route runs.
 */
export function projectTaskRowsQuery(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  filters: TaskListFilters,
  page: { after: TaskListAfter | null; fetchLimit: number },
) {
  const conditions = [eq(task.projectId, projectId), projectVisibility(scope), ...filterConditions(filters)];
  if (page.after !== null) {
    conditions.push(afterCondition(page.after));
  }
  return db
    .select(listColumns)
    .from(task)
    .innerJoin(project, eq(project.id, task.projectId))
    .leftJoin(assigneeUser, eq(assigneeUser.id, task.assigneeUserId))
    .leftJoin(reviewerUser, eq(reviewerUser.id, task.reviewerUserId))
    .where(and(...conditions))
    .orderBy(asc(task.priority), sql`${task.dueDate} IS NULL`, asc(task.dueDate), asc(task.id))
    .limit(page.fetchLimit);
}

/**
 * Up to `fetchLimit` tasks of one visible project in `TASK_LIST_SORT` order,
 * after `after` when set; `null` when the project is hidden or absent.
 */
export async function listProjectTasks(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  filters: TaskListFilters,
  page: { after: TaskListAfter | null; fetchLimit: number },
): Promise<TaskListItem[] | null> {
  // Not one `db.batch()`: Drizzle maps a batched row by column name, which
  // collapses the joined `name` columns. The rows query carries the
  // predicate itself, so a project hidden in between returns no rows.
  const projects = await visibleProjectQuery(db, scope, projectId);
  if (projects.length === 0) {
    return null;
  }
  const rows = await projectTaskRowsQuery(db, scope, projectId, filters, page);
  return rows.map(toListItem);
}

interface ProvenanceRow extends Omit<TaskEvidenceProvenance, "url" | "accepted"> {
  acceptedAt: string | null;
  acceptedById: string | null;
}

/** The GitHub source of an evidence row with its already allowlisted link. */
function toProvenance(
  { acceptedAt, acceptedById, ...source }: ProvenanceRow,
  url: string | null,
  acceptedByName: string | null,
): TaskEvidenceProvenance {
  const by = person(acceptedById, acceptedByName);
  return {
    ...source,
    url,
    accepted: acceptedAt === null || by === null ? null : { at: acceptedAt, by },
  };
}

/** One visible task with its checklist, evidence, blockers and the caller's allowed actions. */
export async function findTaskDetail(
  db: DotteamDb,
  scope: ActorScope,
  taskId: string,
): Promise<TaskDetail | null> {
  const checklistBy = alias(user, "checklist_user");
  const evidenceBy = alias(user, "evidence_user");
  const acceptedBy = alias(user, "accepted_user");
  const blockerOwner = alias(user, "blocker_owner");
  // Sequential reads, not one `db.batch()`: Drizzle maps a batched row by
  // column name, which collapses the joined `id` and `name` columns. The
  // child reads run only after the task passed the predicate.
  const [row] = await db
      .select({
        ...listColumns,
        description: task.description,
        createdById: task.createdByUserId,
        createdByName: creatorUser.name,
        statusChangedAt: task.statusChangedAt,
        createdAt: task.createdAt,
        projectName: project.name,
        projectLifecycle: project.lifecycle,
        projectOwnerUserId: project.ownerUserId,
      })
      .from(task)
      .innerJoin(project, eq(project.id, task.projectId))
      .innerJoin(creatorUser, eq(creatorUser.id, task.createdByUserId))
      .leftJoin(assigneeUser, eq(assigneeUser.id, task.assigneeUserId))
      .leftJoin(reviewerUser, eq(reviewerUser.id, task.reviewerUserId))
      .where(and(eq(task.id, taskId), projectVisibility(scope)))
      .limit(1);
  if (row === undefined) {
    return null;
  }
  const [checklistRows, evidenceRows, blockerRows, dependencyLinks, milestoneLink] = await Promise.all([
    db
      .select({
        id: taskChecklistItem.id,
        label: taskChecklistItem.label,
        required: taskChecklistItem.required,
        position: taskChecklistItem.position,
        completedAt: taskChecklistItem.completedAt,
        completedById: taskChecklistItem.completedByUserId,
        completedByName: checklistBy.name,
        version: taskChecklistItem.version,
      })
      .from(taskChecklistItem)
      .leftJoin(checklistBy, eq(checklistBy.id, taskChecklistItem.completedByUserId))
      .where(eq(taskChecklistItem.taskId, taskId))
      .orderBy(asc(taskChecklistItem.position), asc(taskChecklistItem.id)),
    db
      .select({
        id: taskEvidence.id,
        kind: taskEvidence.kind,
        label: taskEvidence.label,
        url: taskEvidence.url,
        fileId: fileRevision.fileObjectId,
        revisionId: fileRevision.id,
        revisionNumber: fileRevision.revisionNumber,
        filename: fileRevision.originalFilename,
        contentType: fileRevision.contentType,
        byteSize: fileRevision.byteSize,
        fileDeletedAt: fileObject.deletedAt,
        addedById: taskEvidence.addedByUserId,
        addedByName: evidenceBy.name,
        createdAt: taskEvidence.createdAt,
        withdrawnAt: taskEvidence.withdrawnAt,
        version: taskEvidence.version,
        provenance: {
          provider: taskEvidenceProvenance.provider,
          repoFullName: taskEvidenceProvenance.repoFullName,
          externalId: taskEvidenceProvenance.externalId,
          event: taskEvidenceProvenance.eventType,
          sourceActor: taskEvidenceProvenance.sourceActor,
          sourceState: taskEvidenceProvenance.sourceState,
          sourceUpdatedAt: taskEvidenceProvenance.sourceUpdatedAt,
          acceptedAt: taskEvidenceProvenance.acceptedAt,
          acceptedById: taskEvidenceProvenance.acceptedByUserId,
        },
        acceptedByName: acceptedBy.name,
      })
      .from(taskEvidence)
      .innerJoin(evidenceBy, eq(evidenceBy.id, taskEvidence.addedByUserId))
      .leftJoin(taskEvidenceProvenance, eq(taskEvidenceProvenance.taskEvidenceId, taskEvidence.id))
      .leftJoin(acceptedBy, eq(acceptedBy.id, taskEvidenceProvenance.acceptedByUserId))
      .leftJoin(fileRevision, eq(fileRevision.id, taskEvidence.fileRevisionId))
      .leftJoin(fileObject, eq(fileObject.id, fileRevision.fileObjectId))
      .where(eq(taskEvidence.taskId, taskId))
      .orderBy(asc(taskEvidence.createdAt), asc(taskEvidence.id)),
    db
      .select({
        id: blocker.id,
        status: blocker.status,
        impact: blocker.impact,
        required: blocker.required,
        critical: blocker.critical,
        ownerId: blocker.ownerUserId,
        ownerName: blockerOwner.name,
        followUpDate: blocker.followUpDate,
        createdAt: blocker.createdAt,
      })
      .from(blocker)
      .innerJoin(blockerOwner, eq(blockerOwner.id, blocker.ownerUserId))
      .where(eq(blocker.taskId, taskId))
      .orderBy(asc(blocker.createdAt), asc(blocker.id)),
    listTaskDependencyLinks(db, taskId),
    findTaskMilestoneLink(db, taskId),
  ]);
  const checklist: TaskChecklistItem[] = checklistRows.map((item) => ({
    id: item.id,
    label: item.label,
    required: item.required,
    position: item.position,
    completedAt: item.completedAt,
    completedBy: person(item.completedById, item.completedByName),
    version: item.version,
  }));
  const evidence: TaskEvidenceItem[] = evidenceRows.map((stored) => {
    // Both links of a GitHub row are the allowlisted one, so no reader gets a link that leaves the repository.
    const item =
      stored.provenance === null
        ? stored
        : { ...stored, url: githubRepositoryUrl(stored.url, stored.provenance.repoFullName) };
    return {
      id: item.id,
      kind: item.kind,
      label: item.label,
      url: item.url,
      file:
        item.fileId === null || item.revisionId === null
          ? null
          : {
              fileId: item.fileId,
              revisionId: item.revisionId,
              revisionNumber: item.revisionNumber ?? 1,
              filename: item.filename ?? "",
              contentType: item.contentType ?? "",
              byteSize: item.byteSize ?? 0,
              deleted: item.fileDeletedAt !== null,
            },
      addedBy: { id: item.addedById, name: item.addedByName },
      createdAt: item.createdAt,
      withdrawnAt: item.withdrawnAt,
      version: item.version,
      ...(item.provenance === null
        ? {}
        : { provenance: toProvenance(item.provenance, item.url, item.acceptedByName) }),
    };
  });
  const blockers: TaskBlockerSummary[] = blockerRows.map((item) => ({
    id: item.id,
    status: item.status,
    impact: item.impact,
    required: item.required,
    critical: item.critical,
    owner: { id: item.ownerId, name: item.ownerName },
    followUpDate: item.followUpDate,
    createdAt: item.createdAt,
  }));
  return {
    ...toListItem(row),
    projectName: row.projectName,
    description: row.description,
    createdBy: { id: row.createdById, name: row.createdByName },
    statusChangedAt: row.statusChangedAt,
    createdAt: row.createdAt,
    checklist,
    evidence,
    blockers,
    predecessors: dependencyLinks.predecessors,
    successors: dependencyLinks.successors,
    milestone: milestoneLink,
    allowedActions: taskAllowedActions(
      scope,
      {
        status: row.status,
        assigneeUserId: row.assigneeId,
        reviewerUserId: row.reviewerId,
        createdByUserId: row.createdById,
        projectLifecycle: row.projectLifecycle as ProjectLifecycle,
      },
      canRaiseBlocker(scope, {
        id: row.id,
        projectId: row.projectId,
        status: row.status,
        priority: row.priority as TaskPriority,
        assigneeUserId: row.assigneeId,
        reviewerUserId: row.reviewerId,
        createdByUserId: row.createdById,
        version: row.version,
        projectLifecycle: row.projectLifecycle as ProjectLifecycle,
        projectOwnerUserId: row.projectOwnerUserId,
      }),
    ),
  };
}

// `created_at` has whole seconds and activity ids are random UUIDs: entries of
// one second follow SQLite's `rowid` (insert-only table, so insertion order).
// The cursor keeps (`created_at`, `id`) and resolves the cursor row's `rowid`.
// lazy: implicit rowid order; upgrade = an explicit monotonic sequence column.
const activityRowid = sql`"task_activity"."rowid"`;

/** Keyset condition for `created_at` desc, `rowid` desc after the cursor row. */
function activityAfterCondition(after: CursorPosition & { sortValue: string }): SQL {
  return or(
    lt(taskActivity.createdAt, after.sortValue),
    and(
      eq(taskActivity.createdAt, after.sortValue),
      sql`${activityRowid} < (SELECT "cursor_row"."rowid" FROM "task_activity" AS "cursor_row" WHERE "cursor_row"."id" = ${after.id} AND "cursor_row"."task_id" = "task_activity"."task_id")`,
    ),
  ) as SQL;
}

/**
 * Up to `fetchLimit` activity entries of one visible task, newest first,
 * after `after` when set; `null` when the task is hidden or absent.
 */
export async function listTaskActivity(
  db: DotteamDb,
  scope: ActorScope,
  taskId: string,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<TaskActivityItem[] | null> {
  const activityActor = alias(user, "activity_actor");
  const conditions = [eq(taskActivity.taskId, taskId)];
  if (page.after !== null) {
    conditions.push(activityAfterCondition(page.after));
  }
  // One batch is one SQLite snapshot. Every selected column name is distinct,
  // which Drizzle's by-name mapping of a batched row needs.
  const [visibleTasks, rows] = await db.batch([
    db
      .select({ id: task.id })
      .from(task)
      .innerJoin(project, eq(project.id, task.projectId))
      .where(and(eq(task.id, taskId), projectVisibility(scope)))
      .limit(1),
    db
      .select({
        id: taskActivity.id,
        kind: taskActivity.kind,
        actorId: taskActivity.actorUserId,
        actorName: activityActor.name,
        fromStatus: taskActivity.fromStatus,
        toStatus: taskActivity.toStatus,
        reason: taskActivity.reason,
        createdAt: taskActivity.createdAt,
      })
      .from(taskActivity)
      .innerJoin(activityActor, eq(activityActor.id, taskActivity.actorUserId))
      .where(and(...conditions))
      .orderBy(desc(taskActivity.createdAt), desc(activityRowid))
      .limit(page.fetchLimit),
  ]);
  if (visibleTasks.length === 0) {
    return null;
  }
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    actor: { id: row.actorId, name: row.actorName },
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    reason: row.reason,
    createdAt: row.createdAt,
  }));
}

/**
 * The TASK-050 predicate turned around: the current `member` row sees
 * `projectId` (the `owner`, the accountable owner, or a member of a
 * participating team). Matches the guard's `eligible_task_member`, so the
 * picker offers exactly the users a task write accepts.
 */
function memberSeesProject(projectId: string): SQL {
  return sql`(${member.role} = 'owner' OR EXISTS (SELECT 1 FROM ${project} WHERE ${project.id} = ${projectId} AND ${project.ownerUserId} = ${member.userId}) OR EXISTS (SELECT 1 FROM ${projectTeam} INNER JOIN ${teamMembership} ON ${teamMembership.teamId} = ${projectTeam.teamId} WHERE ${projectTeam.projectId} = ${projectId} AND ${teamMembership.userId} = ${member.userId}))`;
}

/** Keyset condition for `name` asc, `id` asc after the cursor row. */
function peopleAfterCondition(after: CursorPosition & { sortValue: string }): SQL {
  return or(gt(user.name, after.sortValue), and(eq(user.name, after.sortValue), gt(user.id, after.id))) as SQL;
}

/**
 * Up to `fetchLimit` active members who see one visible project, by name then
 * user id, after `after` when set; `null` when the project is hidden or
 * absent. Selects the user id and name only, never an email.
 */
export async function listProjectPeople(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<TaskPerson[] | null> {
  const conditions = [eq(member.status, "active"), memberSeesProject(projectId)];
  if (page.after !== null) {
    conditions.push(peopleAfterCondition(page.after));
  }
  // One batch is one SQLite snapshot. Every selected column name is distinct,
  // which Drizzle's by-name mapping of a batched row needs.
  const [projects, rows] = await db.batch([
    visibleProjectQuery(db, scope, projectId),
    db
      .select({ id: user.id, name: user.name })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(...conditions))
      .orderBy(asc(user.name), asc(user.id))
      .limit(page.fetchLimit),
  ]);
  return projects.length === 0 ? null : rows.map((row) => ({ id: row.id, name: row.name }));
}

/** The start and due dates of a task at a version, for the edit date-order check. */
export async function readTaskDates(
  db: DotteamDb,
  taskId: string,
): Promise<{ startDate: string | null; dueDate: string | null; version: number } | null> {
  const [row] = await db
    .select({ startDate: task.startDate, dueDate: task.dueDate, version: task.version })
    .from(task)
    .where(eq(task.id, taskId))
    .limit(1);
  return row ?? null;
}
