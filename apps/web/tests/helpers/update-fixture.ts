import { env, exports } from "cloudflare:workers";
import type { TaskStatus } from "@dotteam/shared";
import { createDb } from "../../src/db/client";
import { createAuth } from "../../src/lib/auth/create-auth";
import { taskActivityChild } from "../../src/lib/execution/task-activity";
import { runGuardedMutation } from "../../src/lib/guarded-mutation";
import { loadActorScope, type ActorScope } from "../../src/lib/permissions/actor-scope";
import { AUTH_ORIGIN, TEST_OWNER, bootstrapTestOwner, cookieHeaderFrom, signIn } from "./auth-fixtures";
import { resetDomainTables } from "./db-domain-reset";
import { resetExecutionTables } from "./db-execution-reset";

// Synthetic TASK-064 update and check-in API fixture (public repository:
// `dotteam.test` only). Teams: Delivery and Ops.
// - `owner`: bootstrapped workspace owner, in no team.
// - `director`: Director in Delivery; `cto`: CTO in Delivery; `staff` and
//   `teammate`: Staff in Delivery.
// - `opsDirector`: Director in Ops; `opsStaff`: Staff in Ops.
// Projects: `p` on Delivery (owned by the Director) and `ops` on Ops (owned
// by the Ops Director). Tasks in `p`: `review` (`in_review`, assignee Staff,
// reviewer Teammate), `work` (`in_progress`, assignee Staff), `other`
// (`in_progress`, assignee Teammate). Task in `ops`: `ops` (`in_progress`,
// assignee Ops Staff).
// Status changes are seeded through the TASK-057 builder (a guarded `task`
// update with a `status_changed` `task_activity` child), as the live
// TASK-063 transitions write them; `setActivityTime` then moves an entry to
// a chosen instant, because the guard stamps `created_at` with the D1 clock.
// Users sign in once per test file; `restoreUpdateFixture()` clears update,
// check-in, activity and ledger rows and restores tasks and memberships.

export const UPDATE_TEAMS = Object.freeze({ delivery: "update-team-delivery", ops: "update-team-ops" });

export const UPDATE_USERS = Object.freeze({
  director: "update-user-director",
  cto: "update-user-cto",
  staff: "update-user-staff",
  teammate: "update-user-teammate",
  opsDirector: "update-user-ops-director",
  opsStaff: "update-user-ops-staff",
});

export const UPDATE_PROJECTS = Object.freeze({ p: "update-project-p", ops: "update-project-ops" });

export const UPDATE_TASKS = Object.freeze({
  review: "update-task-review",
  work: "update-task-work",
  other: "update-task-other",
  ops: "update-task-ops",
});

/** Id prefix of the tasks `seedExtraTasks` adds; `restoreUpdateFixture` deletes them. */
const EXTRA_TASK_PREFIX = "update-task-extra-";

const MEMBER_PASSWORD = "synthetic-member-passphrase-1";

interface MemberSpec {
  userId: string;
  role: "director" | "cto" | "staff";
  teamId: string;
}

const MEMBERS: readonly MemberSpec[] = [
  { userId: UPDATE_USERS.director, role: "director", teamId: UPDATE_TEAMS.delivery },
  { userId: UPDATE_USERS.cto, role: "cto", teamId: UPDATE_TEAMS.delivery },
  { userId: UPDATE_USERS.staff, role: "staff", teamId: UPDATE_TEAMS.delivery },
  { userId: UPDATE_USERS.teammate, role: "staff", teamId: UPDATE_TEAMS.delivery },
  { userId: UPDATE_USERS.opsDirector, role: "director", teamId: UPDATE_TEAMS.ops },
  { userId: UPDATE_USERS.opsStaff, role: "staff", teamId: UPDATE_TEAMS.ops },
];

interface TaskSpec {
  id: string;
  projectId: string;
  status: TaskStatus;
  assignee: string;
  reviewer: string | null;
}

const TASKS: readonly TaskSpec[] = [
  {
    id: UPDATE_TASKS.review,
    projectId: UPDATE_PROJECTS.p,
    status: "in_review",
    assignee: UPDATE_USERS.staff,
    reviewer: UPDATE_USERS.teammate,
  },
  { id: UPDATE_TASKS.work, projectId: UPDATE_PROJECTS.p, status: "in_progress", assignee: UPDATE_USERS.staff, reviewer: null },
  {
    id: UPDATE_TASKS.other,
    projectId: UPDATE_PROJECTS.p,
    status: "in_progress",
    assignee: UPDATE_USERS.teammate,
    reviewer: null,
  },
  { id: UPDATE_TASKS.ops, projectId: UPDATE_PROJECTS.ops, status: "in_progress", assignee: UPDATE_USERS.opsStaff, reviewer: null },
];

export interface UpdateApiMember {
  userId: string;
  name: string;
  cookie: string;
}

export interface UpdateApiFixture {
  owner: UpdateApiMember;
  director: UpdateApiMember;
  cto: UpdateApiMember;
  staff: UpdateApiMember;
  teammate: UpdateApiMember;
  opsDirector: UpdateApiMember;
  opsStaff: UpdateApiMember;
}

export function updateMemberName(userId: string): string {
  return `Synthetic ${userId}`;
}

let ipCounter = 150;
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

/** Resets every table, seeds members, projects and tasks, and signs in every member. */
export async function setupUpdateApiFixture(): Promise<UpdateApiFixture> {
  await resetExecutionTables();
  await resetDomainTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  const passwordHash = await (await createAuth(env).$context).password.hash(MEMBER_PASSWORD);

  const statements: D1PreparedStatement[] = [
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, 'Delivery', 'delivery')").bind(
      UPDATE_TEAMS.delivery,
    ),
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, 'Ops', 'ops')").bind(UPDATE_TEAMS.ops),
  ];
  for (const { userId, role } of MEMBERS) {
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        updateMemberName(userId),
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
  for (const [projectId, ownerUserId, teamId] of [
    [UPDATE_PROJECTS.p, UPDATE_USERS.director, UPDATE_TEAMS.delivery],
    [UPDATE_PROJECTS.ops, UPDATE_USERS.opsDirector, UPDATE_TEAMS.ops],
  ] as const) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle) VALUES (?, ?, ?, ?, ?, 'active')",
      ).bind(projectId, `Synthetic ${projectId}`, `synthetic ${projectId}`, ownerUserId, ownerUserId),
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(projectId, teamId),
    );
  }
  for (const { id, projectId, status, assignee, reviewer } of TASKS) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, assignee_user_id, reviewer_user_id, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, projectId, `Synthetic ${id}`, `synthetic ${id}`, status, assignee, reviewer, UPDATE_USERS.director),
    );
  }
  await env.DB.batch(statements);
  await restoreUpdateFixture();

  const signedIn = async (userId: string): Promise<UpdateApiMember> => ({
    userId,
    name: updateMemberName(userId),
    cookie: await signInCookie(`${userId}@dotteam.test`, MEMBER_PASSWORD),
  });
  return {
    owner: {
      userId: bootstrap.userId,
      name: TEST_OWNER.name,
      cookie: await signInCookie(TEST_OWNER.email, TEST_OWNER.password),
    },
    director: await signedIn(UPDATE_USERS.director),
    cto: await signedIn(UPDATE_USERS.cto),
    staff: await signedIn(UPDATE_USERS.staff),
    teammate: await signedIn(UPDATE_USERS.teammate),
    opsDirector: await signedIn(UPDATE_USERS.opsDirector),
    opsStaff: await signedIn(UPDATE_USERS.opsStaff),
  };
}

const UPDATE_ROWS_CHILD_FIRST = [
  "notification",
  "comment_mention",
  "comment",
  "project_update_task",
  "project_update_revision",
  "project_update",
  "daily_checkin_task",
  "daily_checkin",
  "task_activity",
  "blocker",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
] as const;

/**
 * Clears updates, check-ins, activity, blockers, comments and the mutation
 * ledger, drops the extra tasks of `seedExtraTasks`, and puts back every
 * task (status, assignee, version) and the team memberships of the seeded
 * members a test may have changed.
 */
export async function restoreUpdateFixture(): Promise<void> {
  await env.DB.batch([
    ...UPDATE_ROWS_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare(`DELETE FROM task WHERE id LIKE '${EXTRA_TASK_PREFIX}%'`),
    env.DB.prepare(
      `DELETE FROM team_membership WHERE user_id IN (SELECT value FROM json_each(?))`,
    ).bind(JSON.stringify(MEMBERS.map(({ userId }) => userId))),
    ...MEMBERS.map(({ userId, teamId }) =>
      env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
    ),
    ...TASKS.map(({ id, status, assignee }) =>
      env.DB.prepare("UPDATE task SET status = ?, assignee_user_id = ?, version = 1 WHERE id = ?").bind(
        status,
        assignee,
        id,
      ),
    ),
  ]);
}

/** Adds `count` `in_progress` tasks of project `p` assigned to `assignee`; returns their ids. */
export async function seedExtraTasks(count: number, assignee: string): Promise<string[]> {
  const ids = Array.from({ length: count }, (_, index) => `${EXTRA_TASK_PREFIX}${String(index + 1).padStart(2, "0")}`);
  await env.DB.batch(
    ids.map((id) =>
      env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, assignee_user_id, created_by_user_id)
         VALUES (?, ?, ?, ?, 'in_progress', ?, ?)`,
      ).bind(id, UPDATE_PROJECTS.p, `Synthetic ${id}`, `synthetic ${id}`, assignee, UPDATE_USERS.director),
    ),
  );
  return ids;
}

export async function scopeOf(userId: string): Promise<ActorScope> {
  const scope = await loadActorScope(createDb(env.DB), userId);
  if (scope === null) {
    throw new Error(`no active scope for ${userId}`);
  }
  return scope;
}

let seedKeyCounter = 0;

/**
 * Moves `taskId` from its current status to `toStatus` as `actorId` through
 * the TASK-057 guarded builder: one `task` update with a `status_changed`
 * `task_activity` child, audit, receipt and outbox, as TASK-063 transitions
 * write them. Returns the new activity entry's id.
 */
export async function seedStatusChange(actorId: string, taskId: string, toStatus: TaskStatus): Promise<string> {
  const current = await env.DB.prepare("SELECT status, version FROM task WHERE id = ?")
    .bind(taskId)
    .first<{ status: TaskStatus; version: number }>();
  if (current === null) {
    throw new Error(`no task ${taskId}`);
  }
  seedKeyCounter += 1;
  const result = await runGuardedMutation(env.DB, {
    actorId,
    transport: "web",
    idempotencyKey: `update-seed-${seedKeyCounter}`,
    operation: "task.status_changed",
    resourceTable: "task",
    resourceId: taskId,
    expectedVersion: current.version,
    changes: { status: toStatus },
    children: [taskActivityChild({ kind: "status_changed", fromStatus: current.status, toStatus })],
    rootConditions: [{ kind: "actor_sees_project" }],
  });
  if (!result.ok) {
    throw new Error(`seeding ${taskId} → ${toStatus} failed: ${JSON.stringify(result)}`);
  }
  const entry = await env.DB.prepare(
    "SELECT id FROM task_activity WHERE task_id = ? AND kind = 'status_changed' ORDER BY rowid DESC LIMIT 1",
  )
    .bind(taskId)
    .first<{ id: string }>();
  if (entry === null) {
    throw new Error(`no activity entry for ${taskId}`);
  }
  return entry.id;
}

/** Moves one activity entry to `createdAt` (`YYYY-MM-DDTHH:MM:SSZ`). */
export async function setActivityTime(activityId: string, createdAt: string): Promise<void> {
  await env.DB.prepare("UPDATE task_activity SET created_at = ? WHERE id = ?").bind(createdAt, activityId).run();
}

export async function addToTeam(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId).run();
}

export async function setTaskAssignee(taskId: string, userId: string): Promise<void> {
  await env.DB.prepare("UPDATE task SET assignee_user_id = ? WHERE id = ?").bind(userId, taskId).run();
}

export async function removeFromTeam(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(teamId, userId).run();
}

export interface UpdateRequestOptions {
  /** Serialized as JSON unless already a string. */
  body?: unknown;
  idempotencyKey?: string;
}

/** Calls the Worker on the serving origin as `member` (same-origin `Origin` on writes). */
export function updateApi(
  member: UpdateApiMember,
  method: "GET" | "POST" | "PATCH" | "PUT",
  path: string,
  options: UpdateRequestOptions = {},
): Promise<Response> {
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

export function projectUpdatesPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/updates`;
}

export function updatePath(updateId: string): string {
  return `/api/v1/updates/${encodeURIComponent(updateId)}`;
}

export const UPDATE_COUNTED_TABLES = [
  "project_update",
  "project_update_revision",
  "project_update_task",
  "daily_checkin",
  "daily_checkin_task",
  "notification",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
] as const;
export type UpdateCountedTable = (typeof UPDATE_COUNTED_TABLES)[number];
export type UpdateRowCounts = Record<UpdateCountedTable, number>;

/** Row counts of the update, check-in and mutation-ledger tables, read in one batch. */
export async function countUpdateRows(): Promise<UpdateRowCounts> {
  const results = await env.DB.batch(
    UPDATE_COUNTED_TABLES.map((table) => env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table}`)),
  );
  return Object.fromEntries(
    UPDATE_COUNTED_TABLES.map((table, index) => [
      table,
      (results[index]?.results[0] as { total: number } | undefined)?.total ?? 0,
    ]),
  ) as UpdateRowCounts;
}

export async function selectUpdateRows<T>(sql: string, ...params: unknown[]): Promise<T[]> {
  const { results } = await env.DB.prepare(sql)
    .bind(...params)
    .all<T>();
  return results;
}
