import type { ProjectLifecycle, TaskStatus } from "@dotteam/shared";
import { and, eq } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { project, task, type TaskPriority } from "../../db/schema";
import type { ActorScope } from "./actor-scope";
import { projectVisibility } from "./project-visibility";

// TASK-057 task read through the TASK-050 project predicate (DEC-020, AC-14):
// a task is visible exactly when its project is, so a hidden task and an
// absent one return the same `null` and an API answers both with the same 404.

/** The fields a task command needs to decide authority and build its guarded write. */
export interface VisibleTask {
  id: string;
  projectId: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeUserId: string | null;
  reviewerUserId: string | null;
  createdByUserId: string;
  version: number;
  /** The project's lifecycle (`B02-L2-05` task-write gate). */
  projectLifecycle: ProjectLifecycle;
  /** The project's accountable owner (`B02-L2-06` review fallback). */
  projectOwnerUserId: string;
}

/** One task the scope may see, or `null` for a hidden and an absent id alike. */
export async function loadVisibleTask(
  db: DotteamDb,
  scope: ActorScope | null,
  taskId: string,
): Promise<VisibleTask | null> {
  const [row] = await db
    .select({
      id: task.id,
      projectId: task.projectId,
      status: task.status,
      priority: task.priority,
      assigneeUserId: task.assigneeUserId,
      reviewerUserId: task.reviewerUserId,
      createdByUserId: task.createdByUserId,
      version: task.version,
      projectLifecycle: project.lifecycle,
      projectOwnerUserId: project.ownerUserId,
    })
    .from(task)
    .innerJoin(project, eq(project.id, task.projectId))
    .where(and(eq(task.id, taskId), projectVisibility(scope)))
    .limit(1);
  return row === undefined ? null : { ...row, priority: row.priority as TaskPriority };
}
