import { env, exports } from "cloudflare:workers";
import type { TaskStatus } from "@dotteam/shared";
import { createAuth } from "../../src/lib/auth/create-auth";
import {
  buildRaiseBlockerCommand,
  buildResolveBlockerCommand,
  buildUpdateBlockerCommand,
} from "../../src/lib/blockers/blocker-commands";
import { createComment } from "../../src/lib/comments/comment-create";
import { notificationChildren, type NotificationKindOf } from "../../src/lib/execution/notifications";
import { taskActivityChild } from "../../src/lib/execution/task-activity";
import {
  runGuardedCreate,
  runGuardedMutation,
  type GuardedMutationResult,
} from "../../src/lib/guarded-mutation";
import {
  AUTH_ORIGIN,
  TEST_OWNER,
  bootstrapTestOwner,
  cookieHeaderFrom,
  signIn,
} from "./auth-fixtures";
import { resetDomainTables } from "./db-domain-reset";
import { EXECUTION_TABLES_CHILD_FIRST, resetExecutionTables } from "./db-execution-reset";

// Synthetic TASK-065 inbox and My Work fixture (public repository:
// `dotteam.test` only). Notifications are only ever written by the TASK-057
// guard, so every event here runs the real guarded write with the TASK-057
// builders (`notificationChildren`, `taskActivityChild`) or the TASK-061 and
// TASK-062 services, exactly as the task, blocker and comment commands do.
// - Team X: Director X, Staff A (the usual recipient), Staff B. Team Y:
//   Staff Y. `owner`: bootstrapped, in no team.
// - Project P on X and project Q on Y, both owned by `owner`; project D on X
//   owned by Director X (the `B02-L2-06` accountable-owner review fallback).
// Tasks are inserted per test with `insertInboxTask`; `restoreInboxFixture()`
// clears execution and ledger rows and restores memberships and statuses.

export const INBOX_TEAMS = Object.freeze({ x: "inbox-team-x", y: "inbox-team-y" });

export const INBOX_USERS = Object.freeze({
  directorX: "inbox-user-director-x",
  staffA: "inbox-user-staff-a",
  staffB: "inbox-user-staff-b",
  staffY: "inbox-user-staff-y",
});

export const INBOX_PROJECTS = Object.freeze({
  p: "inbox-project-p",
  q: "inbox-project-q",
  d: "inbox-project-d",
});

const MEMBER_PASSWORD = "synthetic-member-passphrase-1";

const MEMBERS: readonly { userId: string; role: "director" | "staff"; teamId: string }[] = [
  { userId: INBOX_USERS.directorX, role: "director", teamId: INBOX_TEAMS.x },
  { userId: INBOX_USERS.staffA, role: "staff", teamId: INBOX_TEAMS.x },
  { userId: INBOX_USERS.staffB, role: "staff", teamId: INBOX_TEAMS.x },
  { userId: INBOX_USERS.staffY, role: "staff", teamId: INBOX_TEAMS.y },
];

export interface InboxApiMember {
  userId: string;
  cookie: string;
}

export interface InboxApiFixture {
  owner: InboxApiMember;
  directorX: InboxApiMember;
  staffA: InboxApiMember;
  staffB: InboxApiMember;
  staffY: InboxApiMember;
}

export function inboxMemberName(userId: string): string {
  return `Synthetic ${userId}`;
}

let ipCounter = 40;
/** A fresh client IP per sign-in keeps each one in its own rate-limit bucket. */
function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${ipCounter % 250}`;
}

async function signInCookie(email: string, password: string): Promise<string> {
  const response = await signIn({ email, password }, { ip: nextIp() });
  if (response.status !== 200) {
    throw new Error(`sign-in for ${email} failed with ${response.status}`);
  }
  return cookieHeaderFrom(response);
}

let ownerUserId = "";

/** The bootstrapped `owner`'s user id (after `setupInboxApiFixture`). */
export function inboxOwnerId(): string {
  return ownerUserId;
}

/** Resets every table, seeds members, teams and projects, and signs everyone in. */
export async function setupInboxApiFixture(): Promise<InboxApiFixture> {
  await resetExecutionTables();
  await resetDomainTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  ownerUserId = bootstrap.userId;
  const passwordHash = await (await createAuth(env).$context).password.hash(MEMBER_PASSWORD);

  const statements: D1PreparedStatement[] = Object.entries(INBOX_TEAMS).map(([name, teamId]) =>
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(
      teamId,
      `Inbox team ${name}`,
      `inbox team ${name}`,
    ),
  );
  for (const { userId, role } of MEMBERS) {
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        inboxMemberName(userId),
        `${userId}@dotteam.test`,
      ),
      env.DB.prepare(
        "INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES (?, ?, 'credential', ?, ?)",
      ).bind(`account-${userId}`, userId, userId, passwordHash),
      env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, 'active')").bind(
        `member-${userId}`,
        userId,
        role,
      ),
    );
  }
  const projects: readonly [string, string, string][] = [
    [INBOX_PROJECTS.p, ownerUserId, INBOX_TEAMS.x],
    [INBOX_PROJECTS.q, ownerUserId, INBOX_TEAMS.y],
    [INBOX_PROJECTS.d, INBOX_USERS.directorX, INBOX_TEAMS.x],
  ];
  for (const [projectId, projectOwner, teamId] of projects) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle) VALUES (?, ?, ?, ?, ?, 'active')",
      ).bind(projectId, `Synthetic ${projectId}`, `synthetic ${projectId}`, projectOwner, ownerUserId),
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(projectId, teamId),
    );
  }
  await env.DB.batch(statements);
  await restoreInboxFixture();

  const signedIn = async (userId: string): Promise<InboxApiMember> => ({
    userId,
    cookie: await signInCookie(`${userId}@dotteam.test`, MEMBER_PASSWORD),
  });
  return {
    owner: { userId: ownerUserId, cookie: await signInCookie(TEST_OWNER.email, TEST_OWNER.password) },
    directorX: await signedIn(INBOX_USERS.directorX),
    staffA: await signedIn(INBOX_USERS.staffA),
    staffB: await signedIn(INBOX_USERS.staffB),
    staffY: await signedIn(INBOX_USERS.staffY),
  };
}

/**
 * Clears every execution and mutation-ledger row and puts back team
 * memberships, member roles and statuses, and project names a test changed.
 */
export async function restoreInboxFixture(): Promise<void> {
  await env.DB.batch([
    ...EXECUTION_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    ...["audit_event", "mutation_receipt", "outbox_event"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    ...MEMBERS.flatMap(({ userId, role, teamId }) => [
      env.DB.prepare("INSERT OR IGNORE INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
      env.DB.prepare("UPDATE member SET role = ?, status = 'active' WHERE user_id = ?").bind(role, userId),
    ]),
    ...Object.values(INBOX_PROJECTS).map((projectId) =>
      env.DB.prepare("UPDATE project SET name = ? WHERE id = ?").bind(`Synthetic ${projectId}`, projectId),
    ),
  ]);
}

export interface InboxTaskSpec {
  id: string;
  projectId?: string;
  status?: TaskStatus;
  priority?: number;
  assigneeUserId?: string | null;
  reviewerUserId?: string | null;
  dueDate?: string | null;
  title?: string;
}

/** Inserts tasks directly (no notification): the starting state of a test. */
export async function insertInboxTasks(tasks: readonly InboxTaskSpec[]): Promise<void> {
  await env.DB.batch(
    tasks.map((spec) => {
      const title = spec.title ?? `Synthetic ${spec.id}`;
      return env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, priority, assignee_user_id, reviewer_user_id, due_date, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        spec.id,
        spec.projectId ?? INBOX_PROJECTS.p,
        title,
        title.toLowerCase(),
        spec.status ?? "in_progress",
        spec.priority ?? 2,
        spec.assigneeUserId ?? null,
        spec.reviewerUserId ?? null,
        spec.dueDate ?? null,
        ownerUserId,
      );
    }),
  );
}

export async function insertInboxTask(spec: InboxTaskSpec): Promise<void> {
  await insertInboxTasks([spec]);
}

async function taskVersion(taskId: string): Promise<number> {
  const row = await env.DB.prepare("SELECT version FROM task WHERE id = ?").bind(taskId).first<{ version: number }>();
  if (row === null) {
    throw new Error(`task ${taskId} missing`);
  }
  return row.version;
}

function expectCommitted(result: GuardedMutationResult): string {
  if (!result.ok) {
    throw new Error(`guarded fixture write failed: ${JSON.stringify(result)}`);
  }
  return result.result.resourceId;
}

const STATUS_CHANGED_AT = "2026-12-21T09:30:00Z";

/**
 * A status change as the TASK-063 transition command writes it: the guarded
 * `task` update with its `status_changed` activity and, when `notify` is
 * given, that notification kind to `recipients`.
 */
export async function changeTaskStatus(
  actorId: string,
  taskId: string,
  from: TaskStatus,
  to: TaskStatus,
  notify?: { kind: NotificationKindOf<"task">; recipients: readonly (string | null)[] },
): Promise<void> {
  expectCommitted(
    await runGuardedMutation(env.DB, {
      actorId,
      transport: "web",
      idempotencyKey: `inbox-status-${crypto.randomUUID()}`,
      operation: "task.status_changed",
      resourceTable: "task",
      resourceId: taskId,
      expectedVersion: await taskVersion(taskId),
      changes: { status: to, status_changed_at: STATUS_CHANGED_AT },
      children: [
        taskActivityChild({ kind: "status_changed", fromStatus: from, toStatus: to }),
        ...(notify === undefined
          ? []
          : notificationChildren("task", { actorId, kind: notify.kind, recipientUserIds: notify.recipients })),
      ],
    }),
  );
}

/** Assigns (or reassigns) a task as the TASK-060 assignment command does, notifying the assignee. */
export async function assignInboxTask(actorId: string, taskId: string, assigneeUserId: string): Promise<void> {
  expectCommitted(
    await runGuardedMutation(env.DB, {
      actorId,
      transport: "web",
      idempotencyKey: `inbox-assign-${crypto.randomUUID()}`,
      operation: "task.assigned",
      resourceTable: "task",
      resourceId: taskId,
      expectedVersion: await taskVersion(taskId),
      changes: { assignee_user_id: assigneeUserId },
      children: [
        taskActivityChild({ kind: "assigned" }),
        ...notificationChildren("task", { actorId, kind: "task_assigned", recipientUserIds: [assigneeUserId] }),
      ],
    }),
  );
}

/** A field edit that bumps the task version without a status change or notification. */
export async function editInboxTask(
  actorId: string,
  taskId: string,
  changes: { title?: string; reviewer_user_id?: string | null },
): Promise<void> {
  expectCommitted(
    await runGuardedMutation(env.DB, {
      actorId,
      transport: "web",
      idempotencyKey: `inbox-edit-${crypto.randomUUID()}`,
      operation: "task.updated",
      resourceTable: "task",
      resourceId: taskId,
      expectedVersion: await taskVersion(taskId),
      changes:
        changes.title === undefined ? changes : { ...changes, title_normalized: changes.title.toLowerCase() },
      children: [taskActivityChild({ kind: "updated" })],
    }),
  );
}

/** Raises a blocker owned by `ownerUserId` through the TASK-061 command builder; returns its id. */
export async function raiseInboxBlocker(actorId: string, taskId: string, ownerUserId: string): Promise<string> {
  return expectCommitted(
    await runGuardedCreate(
      env.DB,
      buildRaiseBlockerCommand({
        actorId,
        transport: "web",
        idempotencyKey: `inbox-blocker-${crypto.randomUUID()}`,
        taskId,
        ownerUserId,
        request: {
          impact: "Synthetic impact",
          nextAction: "Synthetic next action",
          followUpDate: "2099-01-01",
          required: false,
          critical: false,
        },
      }),
    ),
  );
}

async function blockerVersion(blockerId: string): Promise<number> {
  const row = await env.DB.prepare("SELECT version FROM blocker WHERE id = ?").bind(blockerId).first<{ version: number }>();
  if (row === null) {
    throw new Error(`blocker ${blockerId} missing`);
  }
  return row.version;
}

/** Reassigns a blocker through the TASK-061 command builder (notifies the new owner). */
export async function reassignInboxBlocker(actorId: string, blockerId: string, ownerUserId: string): Promise<void> {
  expectCommitted(
    await runGuardedMutation(
      env.DB,
      buildUpdateBlockerCommand({
        actorId,
        transport: "web",
        idempotencyKey: `inbox-blocker-owner-${crypto.randomUUID()}`,
        blockerId,
        request: { expectedVersion: await blockerVersion(blockerId), ownerUserId },
      }),
    ),
  );
}

/** Resolves a blocker through the TASK-061 command builder. */
export async function resolveInboxBlocker(actorId: string, blockerId: string): Promise<void> {
  expectCommitted(
    await runGuardedMutation(
      env.DB,
      buildResolveBlockerCommand({
        actorId,
        transport: "web",
        idempotencyKey: `inbox-blocker-resolve-${crypto.randomUUID()}`,
        blockerId,
        request: { expectedVersion: await blockerVersion(blockerId), resolutionReason: "Synthetic resolution" },
        resolvedAt: STATUS_CHANGED_AT,
      }),
    ),
  );
}

/**
 * A comment on a task mentioning `mentionUserIds`, through the TASK-062
 * service; the same `idempotencyKey` replays. Returns the comment id.
 */
export async function mentionOnTask(
  actorId: string,
  taskId: string,
  mentionUserIds: readonly string[],
  idempotencyKey = `inbox-mention-${crypto.randomUUID()}`,
): Promise<string> {
  const outcome = await createComment(env.DB, {
    actorId,
    transport: "web",
    parent: { kind: "task", taskId },
    idempotencyKey,
    bodyText: JSON.stringify({ body: "Synthetic mention", mentionUserIds }),
  });
  if (!outcome.ok) {
    throw new Error(`mention failed: ${JSON.stringify(outcome)}`);
  }
  return outcome.comment.id;
}

/** A posted (or draft) project update inserted directly; no update write API exists on this base. */
export async function insertInboxUpdate(
  updateId: string,
  projectId: string,
  authorUserId: string,
  status: "posted" | "draft",
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO project_update (id, project_id, author_user_id, status, period_start, period_end, summary, posted_at)
     VALUES (?, ?, ?, ?, '2026-12-14', '2026-12-20', 'Synthetic summary', ?)`,
  )
    .bind(updateId, projectId, authorUserId, status, status === "posted" ? "2026-12-20T09:00:00Z" : null)
    .run();
}

/** A comment on a project update mentioning `mentionUserIds`, through the TASK-062 service. */
export async function mentionOnUpdate(
  actorId: string,
  updateId: string,
  mentionUserIds: readonly string[],
): Promise<string> {
  const outcome = await createComment(env.DB, {
    actorId,
    transport: "web",
    parent: { kind: "update", updateId },
    idempotencyKey: `inbox-update-mention-${crypto.randomUUID()}`,
    bodyText: JSON.stringify({ body: "Synthetic update mention", mentionUserIds }),
  });
  if (!outcome.ok) {
    throw new Error(`update mention failed: ${JSON.stringify(outcome)}`);
  }
  return outcome.comment.id;
}

export interface InboxNotificationRow {
  id: string;
  recipient_user_id: string;
  kind: string;
  task_id: string | null;
  blocker_id: string | null;
  comment_id: string | null;
  source_version: number | null;
  read_at: string | null;
  created_at: string;
}

export async function selectNotifications(recipientUserId?: string): Promise<InboxNotificationRow[]> {
  const statement =
    recipientUserId === undefined
      ? env.DB.prepare("SELECT * FROM notification ORDER BY created_at, id")
      : env.DB.prepare("SELECT * FROM notification WHERE recipient_user_id = ? ORDER BY created_at, id").bind(
          recipientUserId,
        );
  const { results } = await statement.all<InboxNotificationRow>();
  return results;
}

/** The one notification of `kind` for `recipientUserId` (throws unless exactly one). */
export async function notificationIdOf(recipientUserId: string, kind: string, sourceVersion?: number): Promise<string> {
  const rows = (await selectNotifications(recipientUserId)).filter(
    (row) => row.kind === kind && (sourceVersion === undefined || row.source_version === sourceVersion),
  );
  if (rows.length !== 1) {
    throw new Error(`expected one ${kind} notification for ${recipientUserId}, found ${rows.length}`);
  }
  return rows[0]?.id ?? "";
}

/** Sets notification timestamps directly (list order fixtures only). */
export async function setNotificationCreatedAt(entries: readonly [string, string][]): Promise<void> {
  await env.DB.batch(
    entries.map(([id, createdAt]) =>
      env.DB.prepare("UPDATE notification SET created_at = ? WHERE id = ?").bind(createdAt, id),
    ),
  );
}

export async function removeFromInboxTeam(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(teamId, userId).run();
}

export async function setInboxMemberStatus(userId: string, status: "active" | "suspended"): Promise<void> {
  await env.DB.prepare("UPDATE member SET status = ? WHERE user_id = ?").bind(status, userId).run();
}

export async function countLedgerRows(): Promise<{ audit_event: number; mutation_receipt: number; outbox_event: number }> {
  const [audit, receipt, outbox] = await env.DB.batch(
    ["audit_event", "mutation_receipt", "outbox_event"].map((table) =>
      env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table}`),
    ),
  );
  const total = (result: D1Result | undefined) => (result?.results[0] as { total: number } | undefined)?.total ?? 0;
  return { audit_event: total(audit), mutation_receipt: total(receipt), outbox_event: total(outbox) };
}

export interface InboxRequestOptions {
  method?: "GET" | "POST";
  /** Raw body text for a POST; omitted when undefined. */
  body?: string;
}

/** Calls the Worker on the serving origin as `member` (same-origin `Origin` on POST). */
export function inboxApi(member: InboxApiMember, path: string, options: InboxRequestOptions = {}): Promise<Response> {
  const method = options.method ?? "GET";
  const headers = new Headers({ Cookie: member.cookie });
  if (method !== "GET") {
    headers.set("Origin", AUTH_ORIGIN);
    headers.set("Content-Type", "application/json");
  }
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, { method, headers, body: options.body });
}

export function markReadPath(notificationId: string): string {
  return `/api/v1/inbox/${encodeURIComponent(notificationId)}/read`;
}
