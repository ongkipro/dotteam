import { env, exports } from "cloudflare:workers";
import { createAuth } from "../../src/lib/auth/create-auth";
import {
  AUTH_ORIGIN,
  TEST_OWNER,
  bootstrapTestOwner,
  cookieHeaderFrom,
  signIn,
} from "./auth-fixtures";
import { resetDomainTables } from "./db-domain-reset";
import { resetExecutionTables } from "./db-execution-reset";

// Synthetic TASK-062 comment API fixture (public repository: `dotteam.test`
// only). No `project_update` write API exists yet (TASK-064), so posted and
// draft updates are inserted with direct SQL here.
// - Team X: Director X, Staff X (the usual author), Staff X2 (a teammate),
//   suspended Staff XS. Team Y: Staff Y (another team's Staff).
// - `owner`: bootstrapped owner, in no team.
// - Project P on X (owned by `owner`): tasks T and T2; posted update UP and
//   Director X's draft UD (both by Director X); Staff X's own draft US.
// - Project Q on Y (owned by `owner`): task TQ and posted update UQ.
// Users sign in once per test file; `restoreCommentFixture()` clears comment
// and ledger rows and restores memberships and update statuses between tests.

export const COMMENT_TEAMS = Object.freeze({ x: "comment-team-x", y: "comment-team-y" });

export const COMMENT_USERS = Object.freeze({
  directorX: "comment-user-director-x",
  staffX: "comment-user-staff-x",
  staffX2: "comment-user-staff-x2",
  suspendedX: "comment-user-suspended-x",
  staffY: "comment-user-staff-y",
});

export const COMMENT_PROJECTS = Object.freeze({ p: "comment-project-p", q: "comment-project-q" });

export const COMMENT_TASKS = Object.freeze({
  t: "comment-task-t",
  t2: "comment-task-t2",
  q: "comment-task-q",
});

export const COMMENT_UPDATES = Object.freeze({
  posted: "comment-update-posted",
  draft: "comment-update-draft",
  ownDraft: "comment-update-own-draft",
  postedQ: "comment-update-posted-q",
});

const MEMBER_PASSWORD = "synthetic-member-passphrase-1";
const POSTED_AT = "2026-12-20T09:00:00Z";

interface MemberSpec {
  userId: string;
  role: "director" | "staff";
  status: "active" | "suspended";
  teamId: string;
}

const MEMBERS: readonly MemberSpec[] = [
  { userId: COMMENT_USERS.directorX, role: "director", status: "active", teamId: COMMENT_TEAMS.x },
  { userId: COMMENT_USERS.staffX, role: "staff", status: "active", teamId: COMMENT_TEAMS.x },
  { userId: COMMENT_USERS.staffX2, role: "staff", status: "active", teamId: COMMENT_TEAMS.x },
  { userId: COMMENT_USERS.suspendedX, role: "staff", status: "suspended", teamId: COMMENT_TEAMS.x },
  { userId: COMMENT_USERS.staffY, role: "staff", status: "active", teamId: COMMENT_TEAMS.y },
];

const UPDATES: readonly { id: string; projectId: string; authorUserId: string; posted: boolean }[] = [
  { id: COMMENT_UPDATES.posted, projectId: COMMENT_PROJECTS.p, authorUserId: COMMENT_USERS.directorX, posted: true },
  { id: COMMENT_UPDATES.draft, projectId: COMMENT_PROJECTS.p, authorUserId: COMMENT_USERS.directorX, posted: false },
  { id: COMMENT_UPDATES.ownDraft, projectId: COMMENT_PROJECTS.p, authorUserId: COMMENT_USERS.staffX, posted: false },
  { id: COMMENT_UPDATES.postedQ, projectId: COMMENT_PROJECTS.q, authorUserId: COMMENT_USERS.staffY, posted: true },
];

export interface CommentApiMember {
  userId: string;
  name: string;
  cookie: string;
}

export interface CommentApiFixture {
  owner: CommentApiMember;
  directorX: CommentApiMember;
  staffX: CommentApiMember;
  staffX2: CommentApiMember;
  staffY: CommentApiMember;
}

export function commentMemberName(userId: string): string {
  return `Synthetic ${userId}`;
}

let ipCounter = 100;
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

/** Resets every table, seeds members, projects, tasks and updates, and signs in the active members. */
export async function setupCommentApiFixture(): Promise<CommentApiFixture> {
  await resetExecutionTables();
  await resetDomainTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  const ownerId = bootstrap.userId;
  const passwordHash = await (await createAuth(env).$context).password.hash(MEMBER_PASSWORD);

  const statements: D1PreparedStatement[] = Object.entries(COMMENT_TEAMS).map(([name, teamId]) =>
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(
      teamId,
      `Team ${name}`,
      `team ${name}`,
    ),
  );
  for (const { userId, role, status } of MEMBERS) {
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        commentMemberName(userId),
        `${userId}@dotteam.test`,
      ),
      env.DB.prepare(
        "INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES (?, ?, 'credential', ?, ?)",
      ).bind(`account-${userId}`, userId, userId, passwordHash),
      env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, ?)").bind(
        `member-${userId}`,
        userId,
        role,
        status,
      ),
    );
  }
  for (const [key, projectId] of Object.entries(COMMENT_PROJECTS)) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle) VALUES (?, ?, ?, ?, ?, 'active')",
      ).bind(projectId, `Synthetic ${projectId}`, `synthetic ${projectId}`, ownerId, ownerId),
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(
        projectId,
        key === "p" ? COMMENT_TEAMS.x : COMMENT_TEAMS.y,
      ),
    );
  }
  for (const [taskId, projectId] of [
    [COMMENT_TASKS.t, COMMENT_PROJECTS.p],
    [COMMENT_TASKS.t2, COMMENT_PROJECTS.p],
    [COMMENT_TASKS.q, COMMENT_PROJECTS.q],
  ] as const) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, created_by_user_id)
         VALUES (?, ?, ?, ?, 'in_progress', ?)`,
      ).bind(taskId, projectId, `Synthetic ${taskId}`, `synthetic ${taskId}`, ownerId),
    );
  }
  for (const update of UPDATES) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO project_update (id, project_id, author_user_id, status, period_start, period_end, summary, posted_at)
         VALUES (?, ?, ?, ?, '2026-12-14', '2026-12-20', 'Synthetic summary', ?)`,
      ).bind(
        update.id,
        update.projectId,
        update.authorUserId,
        update.posted ? "posted" : "draft",
        update.posted ? POSTED_AT : null,
      ),
    );
  }
  await env.DB.batch(statements);
  await restoreCommentFixture();

  const signedIn = async (userId: string): Promise<CommentApiMember> => ({
    userId,
    name: commentMemberName(userId),
    cookie: await signInCookie(`${userId}@dotteam.test`, MEMBER_PASSWORD),
  });
  return {
    owner: {
      userId: ownerId,
      name: TEST_OWNER.name,
      cookie: await signInCookie(TEST_OWNER.email, TEST_OWNER.password),
    },
    directorX: await signedIn(COMMENT_USERS.directorX),
    staffX: await signedIn(COMMENT_USERS.staffX),
    staffX2: await signedIn(COMMENT_USERS.staffX2),
    staffY: await signedIn(COMMENT_USERS.staffY),
  };
}

const COMMENT_ROWS_CHILD_FIRST = [
  "notification",
  "comment_mention",
  "comment",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
] as const;

/**
 * Clears comments, mentions, notifications and the mutation ledger, and puts
 * back every team membership and update status a test may have changed.
 */
export async function restoreCommentFixture(): Promise<void> {
  await env.DB.batch([
    ...COMMENT_ROWS_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    ...MEMBERS.map(({ userId, teamId }) =>
      env.DB.prepare("INSERT OR IGNORE INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
    ),
    ...UPDATES.map((update) =>
      env.DB.prepare("UPDATE project_update SET status = ?, posted_at = ? WHERE id = ?").bind(
        update.posted ? "posted" : "draft",
        update.posted ? POSTED_AT : null,
        update.id,
      ),
    ),
  ]);
}

export function taskCommentsPath(taskId: string): string {
  return `/api/v1/tasks/${encodeURIComponent(taskId)}/comments`;
}

export function updateCommentsPath(updateId: string): string {
  return `/api/v1/updates/${encodeURIComponent(updateId)}/comments`;
}

export interface CommentRequestOptions {
  method?: "GET" | "POST";
  /** Serialized as JSON unless already a string. */
  body?: unknown;
  idempotencyKey?: string;
}

/** Calls the Worker on the serving origin as `member` (same-origin `Origin` on POST). */
export function commentApi(
  member: CommentApiMember,
  path: string,
  options: CommentRequestOptions = {},
): Promise<Response> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers = new Headers({ Cookie: member.cookie });
  if (method !== "GET") {
    headers.set("Origin", AUTH_ORIGIN);
    headers.set("Content-Type", "application/json");
  }
  if (options.idempotencyKey !== undefined) {
    headers.set("Idempotency-Key", options.idempotencyKey);
  }
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
    method,
    headers,
    body:
      options.body === undefined
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body),
  });
}

/** `POST` a comment as `member` with key `idempotencyKey`. */
export function postComment(
  member: CommentApiMember,
  path: string,
  body: unknown,
  idempotencyKey = "comment-key-1",
): Promise<Response> {
  return commentApi(member, path, { method: "POST", body, idempotencyKey });
}

export interface SeededComment {
  id: string;
  authorUserId: string;
  createdAt: string;
  taskId?: string;
  projectUpdateId?: string;
  replyToCommentId?: string;
  body?: string;
}

/** Inserts comments directly (list fixtures), in one batch; the project comes from the parent. */
export async function insertComments(comments: readonly SeededComment[]): Promise<void> {
  await env.DB.batch(
    comments.map((seeded) =>
      env.DB.prepare(
        `INSERT INTO comment (id, project_id, task_id, project_update_id, reply_to_comment_id, author_user_id, body, created_at, updated_at)
         VALUES (?, COALESCE((SELECT project_id FROM task WHERE id = ?), (SELECT project_id FROM project_update WHERE id = ?)),
           ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        seeded.id,
        seeded.taskId ?? null,
        seeded.projectUpdateId ?? null,
        seeded.taskId ?? null,
        seeded.projectUpdateId ?? null,
        seeded.replyToCommentId ?? null,
        seeded.authorUserId,
        seeded.body ?? `Synthetic comment ${seeded.id}`,
        seeded.createdAt,
        seeded.createdAt,
      ),
    ),
  );
}

/** Inserts active Staff members (no sign-in) into `teamId`, in one batch. */
export async function insertTeamMembers(teamId: string, userIds: readonly string[]): Promise<void> {
  await env.DB.batch(
    userIds.flatMap((userId) => [
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        commentMemberName(userId),
        `${userId}@dotteam.test`,
      ),
      env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, 'staff', 'active')").bind(
        `member-${userId}`,
        userId,
      ),
      env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
    ]),
  );
}

export async function removeFromTeam(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(teamId, userId).run();
}

/** Flips an update's status directly, as a concurrent update write would. */
export async function setUpdateStatus(updateId: string, status: "draft" | "posted"): Promise<void> {
  await env.DB.prepare("UPDATE project_update SET status = ?, posted_at = ? WHERE id = ?")
    .bind(status, status === "posted" ? POSTED_AT : null, updateId)
    .run();
}

export const COMMENT_COUNTED_TABLES = [
  "comment",
  "comment_mention",
  "notification",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
] as const;
export type CommentCountedTable = (typeof COMMENT_COUNTED_TABLES)[number];
export type CommentRowCounts = Record<CommentCountedTable, number>;

export const NO_COMMENT_ROWS: CommentRowCounts = Object.freeze({
  comment: 0,
  comment_mention: 0,
  notification: 0,
  audit_event: 0,
  mutation_receipt: 0,
  outbox_event: 0,
});

/** Row counts of the comment and mutation-ledger tables, read in one batch. */
export async function countCommentRows(): Promise<CommentRowCounts> {
  const results = await env.DB.batch(
    COMMENT_COUNTED_TABLES.map((table) => env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table}`)),
  );
  return Object.fromEntries(
    COMMENT_COUNTED_TABLES.map((table, index) => [
      table,
      (results[index]?.results[0] as { total: number } | undefined)?.total ?? 0,
    ]),
  ) as CommentRowCounts;
}

export async function selectCommentRows<T>(sql: string, ...params: unknown[]): Promise<T[]> {
  const { results } = await env.DB.prepare(sql)
    .bind(...params)
    .all<T>();
  return results;
}
