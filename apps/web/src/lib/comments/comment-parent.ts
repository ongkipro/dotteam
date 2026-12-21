import { COMMENT_ID_MAX_LENGTH } from "@dotteam/shared/contracts/comments";
import { and, eq } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { project, projectUpdate } from "../../db/schema";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import { loadVisibleTask } from "../permissions/task-visibility";

// What a comment is on (`domain.comments`, TASK-062): a task, or a posted
// project update. Both are read through the TASK-050 project predicate, so a
// hidden parent and an absent one are the same `null` and the API answers
// both with the same 404. An update is commentable only once `posted`: a
// draft, also the caller's own, reads as absent (`B02-L2-15` drafts are
// private), so another author's draft never shows it exists.

export type CommentParent = { kind: "task"; taskId: string } | { kind: "update"; updateId: string };

/** The parent's id; the guarded write binds it to `task_id` or `project_update_id`. */
export function commentParentId(parent: CommentParent): string {
  return parent.kind === "task" ? parent.taskId : parent.updateId;
}

/** A path id that can name a row at all; anything else answers the unknown-id 404 without a query. */
export function isCommentPathId(value: string | undefined): value is string {
  return value !== undefined && value.length > 0 && value.length <= COMMENT_ID_MAX_LENGTH;
}

/** A visible task or a visible posted update the scope may comment on and read comments of. */
export interface CommentableParent {
  parent: CommentParent;
  projectId: string;
}

async function loadCommentableUpdate(
  db: DotteamDb,
  scope: ActorScope,
  updateId: string,
): Promise<CommentableParent | null> {
  const [row] = await db
    .select({ projectId: projectUpdate.projectId })
    .from(projectUpdate)
    .innerJoin(project, eq(project.id, projectUpdate.projectId))
    .where(and(eq(projectUpdate.id, updateId), eq(projectUpdate.status, "posted"), projectVisibility(scope)))
    .limit(1);
  return row === undefined ? null : { parent: { kind: "update", updateId }, projectId: row.projectId };
}

/** The parent if the scope may comment on it now, else `null` (hidden, absent or a draft update). */
export async function loadCommentableParent(
  db: DotteamDb,
  scope: ActorScope,
  parent: CommentParent,
): Promise<CommentableParent | null> {
  if (parent.kind === "update") {
    return loadCommentableUpdate(db, scope, parent.updateId);
  }
  const task = await loadVisibleTask(db, scope, parent.taskId);
  return task === null ? null : { parent, projectId: task.projectId };
}
