import type {
  InboxFilter,
  InboxItem,
  InboxItemKind,
  InboxTab,
  InboxUnreadCountResponse,
  RequestInboxItem,
  RunInboxItem,
} from "@dotteam/shared/contracts/inbox";
import { and, desc, eq, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { alias, type SQLiteTable } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import {
  auditEvent,
  blocker,
  comment,
  commentAssignment,
  conversation,
  handover,
  intakeItem,
  message,
  notification,
  project,
  projectUpdate,
  scopeChange,
  task,
  team,
  user,
  workflowRun,
  workflowRunStep,
  workflowVersionStep,
  type NotificationKind,
} from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";
import { roomAccessSql } from "../permissions/conversation-access-sql";
import { projectVisibility } from "../permissions/project-visibility";
import { visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";
import {
  PROCESS_ITEM_ALIASES,
  itemProjectVisibleSql,
  processItemVisibleSql,
  processResolvedArmsSql,
} from "./inbox-process-sql";

// Inbox reads (`domain.inbox-read`, TASK-065, AC-04, AC-14, `B02-L2-17`).
// A notification row holds ids only; every list and count joins its sources
// at read time. An item is listed and counted only while its project passes
// the TASK-050 predicate for the caller now and its source is open (a mention
// on a project update needs the update `posted`), so a title, snippet or count
// never survives access loss. Titles and names come from the current rows.
// `resolved` is derived from the current source rows and the task's audited
// version ledger; it never reads `read_at` (read is not resolved).
// TASK-113 (`HM-R1`, `HM-R4`): a message item has no project. It is listed and
// counted only when the caller asks for messages (a web session while `rooms`
// is on) and only for a member of its room now, decided inside the statement.
// Without that argument every reader leaves message items out.
// TASK-198 (`KP-R6`): an item of a workflow run or a request has no stored
// project either. A web session gets it while its module is on and its source
// is readable (`inbox-process-sql.ts`); project and scope label come from the
// live record.

/** Kinds a request may see beside the older ones. */
export interface InboxSources {
  /** Message items: a web session while `rooms` is on. */
  readonly messages: boolean;
  /** Items of workflow runs and requests: a web session; the statement reads which modules are on. */
  readonly process: boolean;
}

/** What a personal token gets: only the kinds about a record of a project. */
export const PROJECT_ITEMS_ONLY: InboxSources = Object.freeze({ messages: false, process: false });

/** Cursor binding of the inbox list (`api.pagination`); the tab is a bound filter. */
export const INBOX_LIST_RESOURCE = "inbox";
export const INBOX_LIST_SORT = "created_at:desc,id:desc";

/** The contract's kinds are exactly the notification CHECK kinds of `0010`. */
type SameKinds<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const kindsMatch: SameKinds<InboxItemKind, NotificationKind> = true;
void kindsMatch;

const inboxActor = alias(user, "inbox_actor");
const itemRun = alias(workflowRun, PROCESS_ITEM_ALIASES.run);
const itemStep = alias(workflowRunStep, PROCESS_ITEM_ALIASES.step);
const itemStepText = alias(workflowVersionStep, PROCESS_ITEM_ALIASES.stepText);
const itemRequest = alias(intakeItem, PROCESS_ITEM_ALIASES.request);
const itemChange = alias(scopeChange, PROCESS_ITEM_ALIASES.scopeChange);
const itemProject = alias(project, PROCESS_ITEM_ALIASES.project);
const itemTeam = alias(team, PROCESS_ITEM_ALIASES.team);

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
const roomProject = subqueryAlias(project, "room_project");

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
 * TASK-198 adds the run and request kinds of `KP-R6`.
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
  ${sql.raw(processResolvedArmsSql)}
  ELSE NULL END`;

/** The source task: the notification's task, a blocker's task, or a commented task. */
const sourceTaskIdSql = sql`COALESCE(${notification.taskId}, ${blocker.taskId}, ${comment.taskId})`;

/** The project update a mention points at, for the deep link. */
const sourceUpdateIdSql = sql`COALESCE(${notification.projectUpdateId}, ${comment.projectUpdateId})`;

/** The channel name, or the current project name of a discussion. */
const conversationNameSql = sql<string | null>`COALESCE(${conversation.name}, (SELECT ${roomProject.table.name} FROM ${roomProject.from} WHERE ${roomProject.table.id} = ${conversation.projectId}))`;

/** The alert is about a message, and its recipient is a member of the room now; correlated on `notification`, binds nothing. */
export const recipientIsRoomMemberSql: SQL = visibilitySqlToDrizzle(
  roomAccessSql(
    "member",
    { sql: `"notification"."recipient_user_id"`, params: [] },
    { sql: `"notification"."conversation_id"`, params: [] },
    "inbox",
  ),
);

/** `inProject`, or one of the rules of the other `sources`; each holds only for its own kinds. */
export function inAnySource(inProject: SQL, sources: InboxSources): SQL {
  return or(
    inProject,
    sources.messages ? recipientIsRoomMemberSql : undefined,
    sources.process ? sql.raw(processItemVisibleSql) : undefined,
  ) as SQL;
}

/** Notifications of `scope` the caller can see now, on one tab when given. */
function visibleInboxConditions(scope: ActorScope, tab: InboxTab | null, sources: InboxSources): SQL[] {
  // `project` is left joined, so the `owner` predicate alone would hold for every other row too.
  const projectVisible = and(isNotNull(project.id), projectVisibility(scope)) as SQL;
  const conditions = [
    eq(notification.recipientUserId, scope.userId),
    inAnySource(projectVisible, sources),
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
  sources: InboxSources = PROJECT_ITEMS_ONLY,
  filter?: InboxFilter,
) {
  const conditions = visibleInboxConditions(scope, tab, sources);
  // It only narrows what is visible: without `sources.messages` it leaves nothing.
  if (filter === "messages") {
    conditions.push(isNotNull(notification.messageId));
  }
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
      conversationId: conversation.id,
      conversationKind: conversation.kind,
      conversationName: conversationNameSql,
      messageId: message.id,
      messageRootId: message.rootMessageId,
      runId: itemRun.id,
      runName: itemRun.name,
      runScopeType: itemRun.scopeType,
      runStepId: itemStep.id,
      runStepTitle: itemStepText.title,
      requestId: itemRequest.id,
      requestTitle: itemRequest.title,
      requestProjectId: itemRequest.projectId,
      sourceProjectId: itemProject.id,
      sourceProjectName: itemProject.name,
      sourceTeamId: itemTeam.id,
      sourceTeamName: itemTeam.name,
      resolved: inboxResolvedSql,
    })
    .from(notification)
    // Left join: an alert of a message, run or request has no project.
    .leftJoin(project, eq(project.id, notification.projectId))
    // Left join: the scheduled `handover_escalated` alert has no actor (0006).
    .leftJoin(inboxActor, eq(inboxActor.id, notification.actorUserId))
    .leftJoin(blocker, eq(blocker.id, notification.blockerId))
    .leftJoin(comment, eq(comment.id, notification.commentId))
    .leftJoin(task, eq(task.id, sourceTaskIdSql))
    .leftJoin(projectUpdate, eq(projectUpdate.id, sourceUpdateIdSql))
    .leftJoin(handover, eq(handover.id, notification.handoverId))
    .leftJoin(commentAssignment, eq(commentAssignment.commentId, notification.commentId))
    .leftJoin(conversation, eq(conversation.id, notification.conversationId))
    .leftJoin(message, eq(message.id, notification.messageId))
    .leftJoin(itemRun, eq(itemRun.id, notification.workflowRunId))
    .leftJoin(itemStep, eq(itemStep.id, notification.workflowRunStepId))
    .leftJoin(itemStepText, eq(itemStepText.id, itemStep.versionStepId))
    .leftJoin(itemRequest, eq(itemRequest.id, notification.intakeItemId))
    .leftJoin(itemChange, eq(itemChange.id, notification.scopeChangeId))
    .leftJoin(
      itemProject,
      and(eq(itemProject.id, sql`COALESCE(${itemRun.projectId}, ${itemRequest.projectId})`), sql.raw(itemProjectVisibleSql)),
    )
    .leftJoin(itemTeam, eq(itemTeam.id, itemRun.teamId))
    .where(and(...conditions))
    .orderBy(desc(notification.createdAt), desc(notification.id))
    .limit(page.fetchLimit);
}

type InboxRow = Awaited<ReturnType<typeof inboxRowsQuery>>[number];

/** `null` when the row names none, or one its reader does not see. */
function sourceProjectOf(row: InboxRow): { id: string; name: string } | null {
  return row.sourceProjectId === null || row.sourceProjectName === null
    ? null
    : { id: row.sourceProjectId, name: row.sourceProjectName };
}

/** The fields that every item of a run or a request has. */
function processItemBase({ id, readAt, createdAt, actorId, actorName }: InboxRow) {
  if (actorId === null || actorName === null) {
    throw new Error("run or request notification without its actor");
  }
  return {
    id,
    readAt,
    createdAt,
    actor: { id: actorId, name: actorName },
    task: null,
    update: null,
    handover: null,
    blockerId: null,
    commentId: null,
  };
}

function toRunItem(row: InboxRow, kind: RunInboxItem["kind"]): RunInboxItem {
  const { runId, runName, runScopeType, runStepId, runStepTitle, sourceTeamId, sourceTeamName } = row;
  const project = sourceProjectOf(row);
  let scope: RunInboxItem["scope"] | null = null;
  if (runScopeType === "organization") {
    scope = { scopeType: "organization" };
  } else if (runScopeType === "project" && project !== null) {
    scope = { scopeType: "project", project };
  } else if (runScopeType === "team" && sourceTeamId !== null && sourceTeamName !== null) {
    scope = { scopeType: "team", team: { id: sourceTeamId, name: sourceTeamName } };
  }
  // The statement lists a run item only for a reader of the run's scope.
  if (runId === null || runName === null || scope === null || row.resolved === null) {
    throw new Error("run notification without its run or scope");
  }
  return {
    ...processItemBase(row),
    kind,
    actionRequired: true,
    run: {
      id: runId,
      name: runName,
      step: runStepId === null || runStepTitle === null ? null : { id: runStepId, title: runStepTitle },
    },
    scope,
    project,
    resolved: Number(row.resolved) === 1,
  };
}

function toRequestItem(row: InboxRow, kind: RequestInboxItem["kind"]): RequestInboxItem {
  if (row.requestId === null || row.requestTitle === null) {
    throw new Error("request notification without its request");
  }
  const base = { ...processItemBase(row), request: { id: row.requestId, title: row.requestTitle } };
  const project = sourceProjectOf(row);
  if (row.requestProjectId !== null && project === null) {
    if (kind !== "request_decided") {
      throw new Error("request notification about a hidden project");
    }
    return { ...base, kind, actionRequired: false, projectHidden: true, scope: null, project: null, resolved: null };
  }
  return {
    ...base,
    kind,
    actionRequired: row.actionRequired,
    projectHidden: false,
    scope: project === null ? { scopeType: "organization" } : { scopeType: "project", project },
    project,
    resolved: row.resolved === null ? null : Number(row.resolved) === 1,
  };
}

function toInboxItem(row: InboxRow): InboxItem {
  const { id, kind, readAt, createdAt } = row;
  switch (kind) {
    case "workflow_step_assigned":
    case "workflow_step_review_requested":
    case "workflow_step_returned":
    case "workflow_run_failed":
      return toRunItem(row, kind);
    case "request_triage_requested":
    case "scope_change_decision_requested":
    case "request_decided":
    case "scope_change_decided":
      return toRequestItem(row, kind);
  }
  const actor = row.actorId === null || row.actorName === null ? null : { id: row.actorId, name: row.actorName };
  if (kind === "message_mentioned" || kind === "message_replied") {
    const { conversationId, conversationKind, conversationName, messageId } = row;
    // The table's CHECKs and keys give a message alert its author, room and message; no reader is a member of a `dm`.
    if (
      actor === null ||
      conversationId === null ||
      conversationKind === null ||
      conversationKind === "dm" ||
      conversationName === null ||
      messageId === null
    ) {
      throw new Error("message notification without its author, room or message");
    }
    return {
      id,
      kind,
      actionRequired: false,
      readAt,
      createdAt,
      actor,
      conversation: { id: conversationId, kind: conversationKind, name: conversationName },
      message: { id: messageId, rootId: row.messageRootId },
      project: null,
      task: null,
      update: null,
      handover: null,
      blockerId: null,
      commentId: null,
      resolved: null,
    };
  }
  if (row.projectId === null || row.projectName === null) {
    throw new Error("notification without its project");
  }
  return {
    id,
    kind,
    actionRequired: row.actionRequired,
    readAt,
    createdAt,
    actor,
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
  sources: InboxSources = PROJECT_ITEMS_ONLY,
  filter?: InboxFilter,
): Promise<InboxItem[]> {
  const rows = await inboxRowsQuery(db, scope, tab, page, sources, filter);
  return rows.map(toInboxItem);
}

/** Cursor position of an item: its `createdAt` and `id`. */
export function inboxItemPosition(item: InboxItem): CursorPosition {
  return { sortValue: item.createdAt, id: item.id };
}

/** The unread-count query of `countUnreadInboxItems`, exposed for the plan test. */
export function unreadInboxCountQuery(db: DotteamDb, scope: ActorScope, sources: InboxSources = PROJECT_ITEMS_ONLY) {
  return db
    .select({
      unreadCount: sql<number>`count(*)`,
      action: sql<number>`count(CASE WHEN ${notification.actionRequired} THEN 1 END)`,
    })
    .from(notification)
    .leftJoin(project, eq(project.id, notification.projectId))
    .where(and(...visibleInboxConditions(scope, null, sources), isNull(notification.readAt)));
}

/** Unread items the caller can see now, both tabs together and each: exactly what the lists show unread. */
export async function countUnreadInboxItems(
  db: DotteamDb,
  scope: ActorScope,
  sources: InboxSources = PROJECT_ITEMS_ONLY,
): Promise<Pick<InboxUnreadCountResponse, "unreadCount" | "byTab">> {
  const [row] = await unreadInboxCountQuery(db, scope, sources);
  const unreadCount = Number(row?.unreadCount ?? 0);
  const action = Number(row?.action ?? 0);
  return { unreadCount, byTab: { action, updates: unreadCount - action } };
}
