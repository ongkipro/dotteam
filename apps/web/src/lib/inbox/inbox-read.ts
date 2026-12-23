import type { InboxItem, InboxItemKind, InboxTab } from "@dotteam/shared/contracts/inbox";
import { and, desc, eq, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { alias, type SQLiteTable } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import {
  auditEvent,
  blocker,
  comment,
  commentAssignment,
  handover,
  notification,
  project,
  projectUpdate,
  task,
  user,
  type NotificationKind,
} from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";

// Inbox reads (`domain.inbox-read`, TASK-065, AC-04, AC-14, `B02-L2-17`).
// A notification row holds ids only; every list and count joins its sources
// at read time. An item is listed and counted only while its project passes
// the TASK-050 predicate for the caller now and its source is open (a mention
// on a project update needs the update `posted`), so a title, snippet or count
// never survives access loss. Titles and names come from the current rows.
// `resolved` is derived from the current source rows and the task's audited
// version ledger; it never reads `read_at` (read is not resolved).

/** Cursor binding of the inbox list (`api.pagination`); the tab is a bound filter. */
export const INBOX_LIST_RESOURCE = "inbox";
export const INBOX_LIST_SORT = "created_at:desc,id:desc";

/** The contract's kinds are exactly the notification CHECK kinds of `0006`. */
type SameKinds<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const kindsMatch: SameKinds<InboxItemKind, NotificationKind> = true;
void kindsMatch;

const inboxActor = alias(user, "inbox_actor");

/** Alias names `subqueryAlias` accepts: lowercase SQL identifiers only. */
const SUBQUERY_ALIAS_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * An alias for a raw `sql` subquery: its columns render as `"alias"."col"`
 * and `from` renders the `FROM` item `"table" AS "alias"` (an alias object
 * alone renders only its name). A name outside `SUBQUERY_ALIAS_PATTERN`
 * throws a `TypeError`.
 */
export function subqueryAlias<TTable extends SQLiteTable>(table: TTable, aliasName: string) {
  if (!SUBQUERY_ALIAS_PATTERN.test(aliasName)) {
    throw new TypeError(`invalid subquery alias name: ${JSON.stringify(aliasName)}`);
  }
  return { table: alias(table, aliasName), from: sql`${table} AS ${sql.identifier(aliasName)}` };
}

const statusAudit = subqueryAlias(auditEvent, "status_audit");
const draftComment = subqueryAlias(comment, "draft_comment");
const draftUpdate = subqueryAlias(projectUpdate, "draft_update");

/**
 * The project update a notification points at: its own `project_update_id`,
 * else that of its comment (a mention on an update).
 */
const notificationUpdateIdSql = sql`COALESCE(${notification.projectUpdateId}, (SELECT ${draftComment.table.projectUpdateId} FROM ${draftComment.from} WHERE ${draftComment.table.id} = ${notification.commentId}))`;

/**
 * The notification's source is open: no project update is involved, or it is
 * `posted` (a draft update is private to its author). Correlated on the
 * unaliased `notification` row; primary-key lookups only.
 */
export const notificationSourceOpenSql: SQL = sql`NOT EXISTS (SELECT 1 FROM ${draftUpdate.from} WHERE ${draftUpdate.table.id} = ${notificationUpdateIdSql} AND ${draftUpdate.table.status} <> 'posted')`;

/**
 * 1 when the source row reached a later audited version whose change set
 * `status` to one of `statuses` (`null` on a task: any status other than
 * `in_review`; `"any"`: any status). The audit row is written in the same
 * batch as the guarded write and carries the version it produced, so "later"
 * is decided by version, never by a same-second timestamp.
 */
function laterStatusChangeSql(
  source: { resourceType: "task" | "handover"; id: SQL },
  statuses: readonly string[] | null | "any",
): SQL {
  const statusExpr = sql`json_extract(${statusAudit.table.payloadJson}, '$.changes.status')`;
  const statusTest =
    statuses === "any"
      ? sql`${statusExpr} IS NOT NULL`
      : statuses === null
        ? sql`${statusExpr} <> 'in_review'`
        : sql`${statusExpr} IN (${sql.join(
            statuses.map((status) => sql`${status}`),
            sql`, `,
          )})`;
  return sql`EXISTS (SELECT 1 FROM ${statusAudit.from} WHERE ${statusAudit.table.resourceType} = ${sql.raw(`'${source.resourceType}'`)} AND ${statusAudit.table.resourceId} = ${source.id} AND ${statusAudit.table.resourceVersion} > ${notification.sourceVersion} AND ${statusTest})`;
}

const TASK_SOURCE = { resourceType: "task", id: sql`${task.id}` } as const;
const HANDOVER_SOURCE = { resourceType: "handover", id: sql`${handover.id}` } as const;

const RESUBMITTED_STATUSES = ["in_review", "done", "canceled"] as const;

/**
 * Derived `resolved` of an action item (`B02-L2-17`), `NULL` for an update
 * kind. At `source_version` a review request's task was `in_review` and a
 * changes request's task `in_progress`, so a later version in another status,
 * or a later audited status change, means the obligation no longer stands.
 * A row without `source_version` (never written by the guard) is decided by
 * the current status alone, so an action item never reads `resolved: null`.
 * TASK-078 adds the 0006 action kinds: an offer (or its escalation) stands
 * while the handover is still `offered` with no later audited status change
 * (a re-offer writes a new item), a changes request while it is still
 * `changes_requested` likewise, and an assigned comment while its assignment
 * is not `resolved` and still names the recipient (a reopen unresolves it).
 */
export const inboxResolvedSql = sql<number | null>`CASE ${notification.kind}
  WHEN 'task_assigned' THEN (${task.assigneeUserId} IS NOT ${notification.recipientUserId} OR ${task.status} IN ('done', 'canceled'))
  WHEN 'review_requested' THEN ((${notification.sourceVersion} IS NULL OR ${task.version} > ${notification.sourceVersion}) AND (${task.status} <> 'in_review' OR ${laterStatusChangeSql(TASK_SOURCE, null)}))
  WHEN 'changes_requested' THEN ((${notification.sourceVersion} IS NULL OR ${task.version} > ${notification.sourceVersion}) AND (${task.status} IN ('in_review', 'done', 'canceled') OR ${laterStatusChangeSql(TASK_SOURCE, RESUBMITTED_STATUSES)}))
  WHEN 'blocker_assigned' THEN (${blocker.status} = 'resolved' OR ${blocker.ownerUserId} IS NOT ${notification.recipientUserId})
  WHEN 'handover_offered' THEN (${handover.status} <> 'offered' OR (${notification.sourceVersion} IS NOT NULL AND ${handover.version} > ${notification.sourceVersion} AND ${laterStatusChangeSql(HANDOVER_SOURCE, "any")}))
  WHEN 'handover_escalated' THEN (${handover.status} <> 'offered' OR (${notification.sourceVersion} IS NOT NULL AND ${handover.version} > ${notification.sourceVersion} AND ${laterStatusChangeSql(HANDOVER_SOURCE, "any")}))
  WHEN 'handover_changes_requested' THEN (${handover.status} <> 'changes_requested' OR (${notification.sourceVersion} IS NOT NULL AND ${handover.version} > ${notification.sourceVersion} AND ${laterStatusChangeSql(HANDOVER_SOURCE, "any")}))
  WHEN 'comment_assigned' THEN (${commentAssignment.status} = 'resolved' OR ${commentAssignment.assigneeUserId} IS NOT ${notification.recipientUserId})
  ELSE NULL END`;

/** The source task: the notification's task, a blocker's task, or a commented task. */
const sourceTaskIdSql = sql`COALESCE(${notification.taskId}, ${blocker.taskId}, ${comment.taskId})`;

/** The project update a mention points at, for the deep link. */
const sourceUpdateIdSql = sql`COALESCE(${notification.projectUpdateId}, ${comment.projectUpdateId})`;

/** Notifications of `scope` the caller can see now, on one tab when given. */
function visibleInboxConditions(scope: ActorScope, tab: InboxTab | null): SQL[] {
  const conditions = [
    eq(notification.recipientUserId, scope.userId),
    projectVisibility(scope),
    notificationSourceOpenSql,
  ];
  if (tab !== null) {
    conditions.push(eq(notification.actionRequired, tab === "action"));
  }
  return conditions;
}

/** Where the previous inbox page ended: `created_at` and `id`. */
export type InboxListAfter = CursorPosition & { sortValue: string };

/** Keyset condition for `created_at` desc, `id` desc after the cursor row. */
function afterCondition(after: InboxListAfter): SQL {
  return or(
    lt(notification.createdAt, after.sortValue),
    and(eq(notification.createdAt, after.sortValue), lt(notification.id, after.id)),
  ) as SQL;
}

/**
 * The inbox page query of `listInboxItems`, exposed so the plan test reads
 * the exact SQL the route runs.
 */
export function inboxRowsQuery(
  db: DotteamDb,
  scope: ActorScope,
  tab: InboxTab,
  page: { after: InboxListAfter | null; fetchLimit: number },
) {
  const conditions = visibleInboxConditions(scope, tab);
  if (page.after !== null) {
    conditions.push(afterCondition(page.after));
  }
  return db
    .select({
      id: notification.id,
      kind: notification.kind,
      actionRequired: notification.actionRequired,
      readAt: notification.readAt,
      createdAt: notification.createdAt,
      actorId: notification.actorUserId,
      actorName: inboxActor.name,
      projectId: project.id,
      projectName: project.name,
      taskId: task.id,
      taskTitle: task.title,
      updateId: projectUpdate.id,
      updatePeriodStart: projectUpdate.periodStart,
      updatePeriodEnd: projectUpdate.periodEnd,
      handoverId: handover.id,
      handoverTitle: handover.title,
      handoverEscalatedAt: handover.escalatedAt,
      blockerId: notification.blockerId,
      commentId: notification.commentId,
      resolved: inboxResolvedSql,
    })
    .from(notification)
    .innerJoin(project, eq(project.id, notification.projectId))
    // Left join: the scheduled `handover_escalated` alert has no actor (0006).
    .leftJoin(inboxActor, eq(inboxActor.id, notification.actorUserId))
    .leftJoin(blocker, eq(blocker.id, notification.blockerId))
    .leftJoin(comment, eq(comment.id, notification.commentId))
    .leftJoin(task, eq(task.id, sourceTaskIdSql))
    .leftJoin(projectUpdate, eq(projectUpdate.id, sourceUpdateIdSql))
    .leftJoin(handover, eq(handover.id, notification.handoverId))
    .leftJoin(commentAssignment, eq(commentAssignment.commentId, notification.commentId))
    .where(and(...conditions))
    .orderBy(desc(notification.createdAt), desc(notification.id))
    .limit(page.fetchLimit);
}

type InboxRow = Awaited<ReturnType<typeof inboxRowsQuery>>[number];

function toInboxItem(row: InboxRow): InboxItem {
  return {
    id: row.id,
    kind: row.kind,
    actionRequired: row.actionRequired,
    readAt: row.readAt,
    createdAt: row.createdAt,
    actor: row.actorId === null || row.actorName === null ? null : { id: row.actorId, name: row.actorName },
    project: { id: row.projectId, name: row.projectName },
    task: row.taskId === null || row.taskTitle === null ? null : { id: row.taskId, title: row.taskTitle },
    update:
      row.updateId === null || row.updatePeriodStart === null || row.updatePeriodEnd === null
        ? null
        : { id: row.updateId, periodStart: row.updatePeriodStart, periodEnd: row.updatePeriodEnd },
    // Only handover kinds carry `handover_id` (the 0006 notification CHECK).
    handover:
      row.handoverId === null || row.handoverTitle === null
        ? null
        : { id: row.handoverId, title: row.handoverTitle, escalatedAt: row.handoverEscalatedAt },
    blockerId: row.blockerId,
    commentId: row.commentId,
    resolved: row.resolved === null ? null : Number(row.resolved) === 1,
  };
}

/** Up to `fetchLimit` visible items of one tab, newest first, after `after` when set. */
export async function listInboxItems(
  db: DotteamDb,
  scope: ActorScope,
  tab: InboxTab,
  page: { after: InboxListAfter | null; fetchLimit: number },
): Promise<InboxItem[]> {
  const rows = await inboxRowsQuery(db, scope, tab, page);
  return rows.map(toInboxItem);
}

/** Cursor position of an item: its `createdAt` and `id`. */
export function inboxItemPosition(item: InboxItem): CursorPosition {
  return { sortValue: item.createdAt, id: item.id };
}

/** The unread-count query of `countUnreadInboxItems`, exposed for the plan test. */
export function unreadInboxCountQuery(db: DotteamDb, scope: ActorScope) {
  return db
    .select({ unreadCount: sql<number>`count(*)` })
    .from(notification)
    .innerJoin(project, eq(project.id, notification.projectId))
    .where(and(...visibleInboxConditions(scope, null), isNull(notification.readAt)));
}

/** Unread items of both tabs the caller can see now: exactly what the lists show unread. */
export async function countUnreadInboxItems(db: DotteamDb, scope: ActorScope): Promise<number> {
  const [row] = await unreadInboxCountQuery(db, scope);
  return Number(row?.unreadCount ?? 0);
}
