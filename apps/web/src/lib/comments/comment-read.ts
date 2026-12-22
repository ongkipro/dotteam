import type { Comment, CommentThread } from "@dotteam/shared/contracts/comments";
import { and, asc, eq, gt, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import { comment, commentAssignment, commentMention, project, projectUpdate, task, user } from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import {
  assignmentPeople,
  commentAssignmentAllowedActions,
  commentAssignmentColumns,
  toCommentAssignment,
  type CommentAssignmentRow,
} from "./comment-assignment";
import type { CommentParent } from "./comment-parent";

// Comment reads (`domain.comments`, TASK-062). A list pages over the
// top-level comments of one task or posted update, oldest first by
// (`created_at`, `id`), and nests every reply under its top-level comment,
// oldest first. The caller checks the parent through the TASK-050 predicate
// on every page (`loadCommentableParent`); a cursor only says where the
// previous page ended. Rows are built from an explicit field allowlist; the
// body is returned verbatim. TASK-082 adds to each top-level comment its
// assignment (`comment_assignment`, or `null`) and the reader's assignment
// `allowedActions` (`comment-assignment.ts`), read in the same snapshot.

/** Cursor binding of the task and update comment lists (`api.pagination`). */
export const TASK_COMMENT_LIST_RESOURCE = "task_comments";
export const UPDATE_COMMENT_LIST_RESOURCE = "update_comments";
export const COMMENT_LIST_SORT = "created_at:asc,id:asc";

const author = alias(user, "comment_author");

/**
 * Mentioned members of the current `comment` row as a JSON array of
 * `{ id, name }`, read by a correlated subquery so one statement serves the
 * page (no per-row query, no bound-parameter list of page ids).
 */
const mentionsJsonSql = sql<string>`(SELECT json_group_array(json_object('id', ${user.id}, 'name', ${user.name})) FROM ${commentMention} INNER JOIN ${user} ON ${user.id} = ${commentMention.userId} WHERE ${commentMention.commentId} = ${comment.id})`;

const commentColumns = {
  id: comment.id,
  replyToCommentId: comment.replyToCommentId,
  authorId: comment.authorUserId,
  authorName: author.name,
  body: comment.body,
  mentionsJson: mentionsJsonSql,
  createdAt: comment.createdAt,
};

interface CommentRow {
  id: string;
  replyToCommentId: string | null;
  authorId: string;
  authorName: string;
  body: string;
  mentionsJson: string;
  createdAt: string;
}

function parseMentions(json: string): Comment["mentions"] {
  const mentions = JSON.parse(json) as Comment["mentions"];
  return mentions.toSorted((left, right) =>
    left.name === right.name ? (left.id < right.id ? -1 : 1) : left.name < right.name ? -1 : 1,
  );
}

function toComment(row: CommentRow): Comment {
  return {
    id: row.id,
    replyToCommentId: row.replyToCommentId,
    author: { id: row.authorId, name: row.authorName },
    body: row.body,
    mentions: parseMentions(row.mentionsJson),
    createdAt: row.createdAt,
  };
}

/** The `comment` table or an alias of it. */
interface CommentColumns {
  id: AnySQLiteColumn;
  taskId: AnySQLiteColumn;
  projectUpdateId: AnySQLiteColumn;
  createdAt: AnySQLiteColumn;
}

/** Rows of `table` on the parent. */
function onParent(table: CommentColumns, parent: CommentParent): SQL {
  return parent.kind === "task"
    ? eq(table.taskId, parent.taskId)
    : eq(table.projectUpdateId, parent.updateId);
}

export interface CommentThreadPageRequest {
  /** The previous page's last top-level comment; `null` on the first page. */
  after: { sortValue: string; id: string } | null;
  fetchLimit: number;
}

/** The lifecycle of the parent's project (one row: the caller checked the parent). */
function parentProjectLifecycle(db: DotteamDb, parent: CommentParent) {
  return parent.kind === "task"
    ? db
        .select({ lifecycle: project.lifecycle })
        .from(task)
        .innerJoin(project, eq(project.id, task.projectId))
        .where(eq(task.id, parent.taskId))
        .limit(1)
    : db
        .select({ lifecycle: project.lifecycle })
        .from(projectUpdate)
        .innerJoin(project, eq(project.id, projectUpdate.projectId))
        .where(eq(projectUpdate.id, parent.updateId))
        .limit(1);
}

/**
 * Up to `fetchLimit` top-level comments on `parent` after the cursor, each
 * with all of its replies and its assignment. Threads, replies, assignments
 * and the project lifecycle are read in one `batch()` (one SQLite snapshot),
 * so a reply never appears without its thread. The caller has already
 * checked the parent under `scope`, whose assignment `allowedActions` each
 * thread carries.
 */
export async function listCommentThreads(
  db: DotteamDb,
  scope: ActorScope,
  parent: CommentParent,
  page: CommentThreadPageRequest,
): Promise<CommentThread[]> {
  const thread = alias(comment, "thread");
  const afterCursor = (table: CommentColumns): SQL | undefined =>
    page.after === null
      ? undefined
      : or(
          gt(table.createdAt, page.after.sortValue),
          and(eq(table.createdAt, page.after.sortValue), gt(table.id, page.after.id)),
        );
  const threadPage = db
    .select({ id: thread.id })
    .from(thread)
    .where(and(onParent(thread, parent), isNull(thread.replyToCommentId), afterCursor(thread)))
    .orderBy(asc(thread.createdAt), asc(thread.id))
    .limit(page.fetchLimit);

  const { assigneeUser, assignerUser, resolverUser } = assignmentPeople;
  const [threadRows, replyRows, assignmentRows, lifecycleRows] = await db.batch([
    db
      .select(commentColumns)
      .from(comment)
      .innerJoin(author, eq(author.id, comment.authorUserId))
      .where(and(onParent(comment, parent), isNull(comment.replyToCommentId), afterCursor(comment)))
      .orderBy(asc(comment.createdAt), asc(comment.id))
      .limit(page.fetchLimit),
    db
      .select(commentColumns)
      .from(comment)
      .innerJoin(author, eq(author.id, comment.authorUserId))
      .where(and(onParent(comment, parent), inArray(comment.replyToCommentId, threadPage)))
      .orderBy(asc(comment.createdAt), asc(comment.id)),
    db
      .select(commentAssignmentColumns)
      .from(commentAssignment)
      .innerJoin(assigneeUser, eq(assigneeUser.id, commentAssignment.assigneeUserId))
      .innerJoin(assignerUser, eq(assignerUser.id, commentAssignment.assignedByUserId))
      .leftJoin(resolverUser, eq(resolverUser.id, commentAssignment.resolvedByUserId))
      .where(inArray(commentAssignment.commentId, threadPage)),
    parentProjectLifecycle(db, parent),
  ]);
  const [parentProject] = lifecycleRows;
  if (parentProject === undefined) {
    return [];
  }
  const assignmentsByComment = new Map<string, CommentAssignmentRow>(
    assignmentRows.map((row) => [row.assignmentCommentId, row]),
  );

  const repliesByThread = new Map<string, Comment[]>();
  for (const row of replyRows) {
    const threadId = row.replyToCommentId ?? "";
    repliesByThread.set(threadId, [...(repliesByThread.get(threadId) ?? []), toComment(row)]);
  }
  return threadRows.map((row) => {
    const assignment = assignmentsByComment.get(row.id) ?? null;
    return {
      ...toComment(row),
      replyToCommentId: null,
      replies: repliesByThread.get(row.id) ?? [],
      assignment: assignment === null ? null : toCommentAssignment(assignment),
      allowedActions: commentAssignmentAllowedActions(scope, {
        projectLifecycle: parentProject.lifecycle,
        assignment: assignment === null ? null : { ...assignment, status: assignment.assignmentStatus },
      }),
    };
  });
}

/** Cursor position of a thread: its top-level comment's `created_at` and `id`. */
export function commentThreadPosition(thread: CommentThread): CursorPosition {
  return { sortValue: thread.createdAt, id: thread.id };
}

/**
 * One comment the scope may read now: its project passes the TASK-050
 * predicate and, on an update, the update is `posted`. `null` otherwise.
 */
export async function findVisibleComment(
  db: DotteamDb,
  scope: ActorScope,
  commentId: string,
): Promise<Comment | null> {
  const [row] = await db
    .select(commentColumns)
    .from(comment)
    .innerJoin(author, eq(author.id, comment.authorUserId))
    .innerJoin(project, eq(project.id, comment.projectId))
    .leftJoin(projectUpdate, eq(projectUpdate.id, comment.projectUpdateId))
    .where(
      and(
        eq(comment.id, commentId),
        projectVisibility(scope),
        or(isNull(comment.projectUpdateId), eq(projectUpdate.status, "posted")),
      ),
    )
    .limit(1);
  return row === undefined ? null : toComment(row);
}
