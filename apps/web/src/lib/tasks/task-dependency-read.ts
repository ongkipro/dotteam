import type {
  ProjectDependencyItem,
  TaskDependencyLink,
  TaskMilestoneLink,
} from "@dotteam/shared/contracts/tasks";
import { and, asc, eq, gt, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import { milestone, milestoneTask, project, task, taskDependency } from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import { isTaskLeader, projectAcceptsTaskWrites } from "./task-authority";

// Finish-to-start dependency reads (TASK-083, `domain.task-dependencies`,
// `B03-L2-06`): the links of one task for its detail (the caller has already
// read the task through the TASK-050 predicate, and a link never leaves its
// project), the task's milestone link, and the project dependency list,
// which applies the predicate itself (hidden = absent). Every list has a
// deterministic order with an `id` tie-break.

/** Cursor binding of the project dependency list (`api.pagination`). */
export const PROJECT_DEPENDENCY_RESOURCE = "project-dependencies";
export const PROJECT_DEPENDENCY_SORT = "created_at:asc,id:asc";

const linkedTask = alias(task, "linked_task");

const linkColumns = {
  dependencyId: taskDependency.id,
  taskId: linkedTask.id,
  title: linkedTask.title,
  status: linkedTask.status,
  version: linkedTask.version,
};

/** The predecessors and successors of one task, oldest link first. */
export async function listTaskDependencyLinks(
  db: DotteamDb,
  taskId: string,
): Promise<{ predecessors: TaskDependencyLink[]; successors: TaskDependencyLink[] }> {
  const [predecessorRows, successorRows] = await Promise.all([
    db
      .select(linkColumns)
      .from(taskDependency)
      .innerJoin(linkedTask, eq(linkedTask.id, taskDependency.predecessorTaskId))
      .where(eq(taskDependency.successorTaskId, taskId))
      .orderBy(asc(taskDependency.createdAt), asc(taskDependency.id)),
    db
      .select(linkColumns)
      .from(taskDependency)
      .innerJoin(linkedTask, eq(linkedTask.id, taskDependency.successorTaskId))
      .where(eq(taskDependency.predecessorTaskId, taskId))
      .orderBy(asc(taskDependency.createdAt), asc(taskDependency.id)),
  ]);
  const toLink = (row: (typeof predecessorRows)[number]): TaskDependencyLink => ({
    dependencyId: row.dependencyId,
    task: { id: row.taskId, title: row.title, status: row.status, version: row.version },
  });
  return { predecessors: predecessorRows.map(toLink), successors: successorRows.map(toLink) };
}

/** The milestone one task is linked to, or `null` (a task has at most one). */
export async function findTaskMilestoneLink(db: DotteamDb, taskId: string): Promise<TaskMilestoneLink | null> {
  const [row] = await db
    .select({ id: milestone.id, name: milestone.name, status: milestone.status, required: milestoneTask.required })
    .from(milestoneTask)
    .innerJoin(milestone, eq(milestone.id, milestoneTask.milestoneId))
    .where(eq(milestoneTask.taskId, taskId))
    .limit(1);
  return row ?? null;
}

/** Keyset condition for `created_at` asc, `id` asc after the cursor row. */
function dependencyAfterCondition(after: CursorPosition & { sortValue: string }): SQL {
  return or(
    gt(taskDependency.createdAt, after.sortValue),
    and(eq(taskDependency.createdAt, after.sortValue), gt(taskDependency.id, after.id)),
  ) as SQL;
}

/**
 * Up to `fetchLimit` dependencies of one visible project, oldest first, after
 * `after` when set; `null` when the project is hidden or absent. `remove` is
 * the leader rule of `DELETE` on a project that accepts task writes.
 */
export async function listProjectDependencies(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<ProjectDependencyItem[] | null> {
  const [visible] = await db
    .select({ lifecycle: project.lifecycle })
    .from(project)
    .where(and(eq(project.id, projectId), projectVisibility(scope)))
    .limit(1);
  if (visible === undefined) {
    return null;
  }
  const predecessorTask = alias(task, "predecessor_task");
  const successorTask = alias(task, "successor_task");
  const conditions = [eq(taskDependency.projectId, projectId)];
  if (page.after !== null) {
    conditions.push(dependencyAfterCondition(page.after));
  }
  // The rows query joins `project` through the predicate too, so a project
  // hidden after the check above returns no rows.
  const rows = await db
    .select({
      id: taskDependency.id,
      createdAt: taskDependency.createdAt,
      predecessorId: predecessorTask.id,
      predecessorTitle: predecessorTask.title,
      predecessorStatus: predecessorTask.status,
      predecessorVersion: predecessorTask.version,
      successorId: successorTask.id,
      successorTitle: successorTask.title,
      successorStatus: successorTask.status,
      successorVersion: successorTask.version,
    })
    .from(taskDependency)
    .innerJoin(project, eq(project.id, taskDependency.projectId))
    .innerJoin(predecessorTask, eq(predecessorTask.id, taskDependency.predecessorTaskId))
    .innerJoin(successorTask, eq(successorTask.id, taskDependency.successorTaskId))
    .where(and(...conditions, projectVisibility(scope)))
    .orderBy(asc(taskDependency.createdAt), asc(taskDependency.id))
    .limit(page.fetchLimit);
  const remove = isTaskLeader(scope) && projectAcceptsTaskWrites(visible.lifecycle);
  return rows.map((row) => ({
    id: row.id,
    predecessor: {
      id: row.predecessorId,
      title: row.predecessorTitle,
      status: row.predecessorStatus,
      version: row.predecessorVersion,
    },
    successor: {
      id: row.successorId,
      title: row.successorTitle,
      status: row.successorStatus,
      version: row.successorVersion,
    },
    createdAt: row.createdAt,
    allowedActions: { remove },
  }));
}
