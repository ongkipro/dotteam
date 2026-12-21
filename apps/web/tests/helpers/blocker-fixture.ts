import { addCalendarDays } from "@dotteam/shared";
import { env, exports } from "cloudflare:workers";
import { createAuth } from "../../src/lib/auth/create-auth";
import { wibToday } from "../../src/lib/blockers/blocker-commands";
import { AUTH_ORIGIN, TEST_OWNER, bootstrapTestOwner, cookieHeaderFrom, signIn } from "./auth-fixtures";
import { resetDomainTables } from "./db-domain-reset";
import { resetExecutionTables } from "./db-execution-reset";

// Synthetic TASK-061 blocker API fixture (public repository: `dotteam.test`
// only). Teams: X "Delivery", Z "Ops".
// - `owner`: bootstrapped workspace owner, in no team.
// - `director`: Director in Delivery.
// - `assignee`, `reviewer`, `teammate`: Staff in Delivery.
// - `opsStaff`: Staff in Ops only; `opsDirector`: Director in Ops only.
// - `suspended`: suspended Staff in Delivery (never signed in).
// Projects: Delivery `p` (active) and `closed` (completed) on X, owned by the
// Director; Ops `ops` (active) on Z, owned by the Ops Director.
// Tasks: `t` in `p` is `in_progress` (assignee, reviewer); `done` and
// `canceled` in `p` are `done` and `canceled` (same people); `closed` in the
// completed project is `in_progress`; `ops` in `ops` is `in_progress`,
// assigned to the Ops Staff.
// Users sign in once per test file; `resetBlockerRows()` clears only blocker
// rows, their children and the mutation ledger between tests.

export const BLOCKER_TEAMS = Object.freeze({ delivery: "blocker-team-delivery", ops: "blocker-team-ops" });

export const BLOCKER_USERS = Object.freeze({
  director: "blocker-user-director",
  assignee: "blocker-user-assignee",
  reviewer: "blocker-user-reviewer",
  teammate: "blocker-user-teammate",
  opsStaff: "blocker-user-ops-staff",
  opsDirector: "blocker-user-ops-director",
  suspended: "blocker-user-suspended",
});

export const BLOCKER_PROJECTS = Object.freeze({
  p: "blocker-project-delivery",
  closed: "blocker-project-closed",
  ops: "blocker-project-ops",
});

export const BLOCKER_TASKS = Object.freeze({
  t: "blocker-task-t",
  done: "blocker-task-done",
  canceled: "blocker-task-canceled",
  closed: "blocker-task-closed",
  ops: "blocker-task-ops",
});

const MEMBER_PASSWORD = "synthetic-member-passphrase-1";

interface MemberSpec {
  userId: string;
  role: "director" | "staff";
  status: "active" | "suspended";
  teamId: string;
}

const MEMBERS: readonly MemberSpec[] = [
  { userId: BLOCKER_USERS.director, role: "director", status: "active", teamId: BLOCKER_TEAMS.delivery },
  { userId: BLOCKER_USERS.assignee, role: "staff", status: "active", teamId: BLOCKER_TEAMS.delivery },
  { userId: BLOCKER_USERS.reviewer, role: "staff", status: "active", teamId: BLOCKER_TEAMS.delivery },
  { userId: BLOCKER_USERS.teammate, role: "staff", status: "active", teamId: BLOCKER_TEAMS.delivery },
  { userId: BLOCKER_USERS.opsStaff, role: "staff", status: "active", teamId: BLOCKER_TEAMS.ops },
  { userId: BLOCKER_USERS.opsDirector, role: "director", status: "active", teamId: BLOCKER_TEAMS.ops },
  { userId: BLOCKER_USERS.suspended, role: "staff", status: "suspended", teamId: BLOCKER_TEAMS.delivery },
];

export interface BlockerApiMember {
  userId: string;
  cookie: string;
}

export interface BlockerApiFixture {
  owner: BlockerApiMember;
  director: BlockerApiMember;
  assignee: BlockerApiMember;
  reviewer: BlockerApiMember;
  teammate: BlockerApiMember;
  opsStaff: BlockerApiMember;
  opsDirector: BlockerApiMember;
}

export function blockerMemberName(userId: string): string {
  return `Synthetic ${userId}`;
}

let ipCounter = 0;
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

/** Resets every table, seeds teams, members, projects and tasks, and signs in the active members. */
export async function setupBlockerApiFixture(): Promise<BlockerApiFixture> {
  await resetExecutionTables();
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await resetDomainTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  const passwordHash = await (await createAuth(env).$context).password.hash(MEMBER_PASSWORD);

  const statements: D1PreparedStatement[] = [
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, 'Delivery', 'delivery')").bind(
      BLOCKER_TEAMS.delivery,
    ),
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, 'Ops', 'ops')").bind(BLOCKER_TEAMS.ops),
  ];
  for (const { userId, role, status, teamId } of MEMBERS) {
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        blockerMemberName(userId),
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
      env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
    );
  }
  const projects = [
    { id: BLOCKER_PROJECTS.p, ownerUserId: BLOCKER_USERS.director, lifecycle: "active", teamId: BLOCKER_TEAMS.delivery },
    {
      id: BLOCKER_PROJECTS.closed,
      ownerUserId: BLOCKER_USERS.director,
      lifecycle: "completed",
      teamId: BLOCKER_TEAMS.delivery,
    },
    { id: BLOCKER_PROJECTS.ops, ownerUserId: BLOCKER_USERS.opsDirector, lifecycle: "active", teamId: BLOCKER_TEAMS.ops },
  ];
  for (const { id, ownerUserId, lifecycle, teamId } of projects) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(id, `Synthetic ${id}`, `synthetic ${id}`, ownerUserId, ownerUserId, lifecycle),
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(id, teamId),
    );
  }
  const tasks = [
    { id: BLOCKER_TASKS.t, projectId: BLOCKER_PROJECTS.p, status: "in_progress", assignee: BLOCKER_USERS.assignee, reviewer: BLOCKER_USERS.reviewer },
    { id: BLOCKER_TASKS.done, projectId: BLOCKER_PROJECTS.p, status: "done", assignee: BLOCKER_USERS.assignee, reviewer: BLOCKER_USERS.reviewer },
    { id: BLOCKER_TASKS.canceled, projectId: BLOCKER_PROJECTS.p, status: "canceled", assignee: BLOCKER_USERS.assignee, reviewer: BLOCKER_USERS.reviewer },
    { id: BLOCKER_TASKS.closed, projectId: BLOCKER_PROJECTS.closed, status: "in_progress", assignee: BLOCKER_USERS.assignee, reviewer: null },
    { id: BLOCKER_TASKS.ops, projectId: BLOCKER_PROJECTS.ops, status: "in_progress", assignee: BLOCKER_USERS.opsStaff, reviewer: null },
  ];
  for (const { id, projectId, status, assignee, reviewer } of tasks) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, assignee_user_id, reviewer_user_id, created_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, projectId, `Synthetic ${id}`, `synthetic ${id}`, status, assignee, reviewer, BLOCKER_USERS.director),
    );
  }
  await env.DB.batch(statements);

  const signedIn = async (userId: string): Promise<BlockerApiMember> => ({
    userId,
    cookie: await signInCookie(`${userId}@dotteam.test`, MEMBER_PASSWORD),
  });
  return {
    owner: { userId: bootstrap.userId, cookie: await signInCookie(TEST_OWNER.email, TEST_OWNER.password) },
    director: await signedIn(BLOCKER_USERS.director),
    assignee: await signedIn(BLOCKER_USERS.assignee),
    reviewer: await signedIn(BLOCKER_USERS.reviewer),
    teammate: await signedIn(BLOCKER_USERS.teammate),
    opsStaff: await signedIn(BLOCKER_USERS.opsStaff),
    opsDirector: await signedIn(BLOCKER_USERS.opsDirector),
  };
}

const BLOCKER_ROW_TABLES_CHILD_FIRST = [
  "notification",
  "task_activity",
  "blocker",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
] as const;

/** Clears blockers, their activity and notifications and the mutation ledger; people, projects and tasks stay. */
export async function resetBlockerRows(): Promise<void> {
  await env.DB.batch(BLOCKER_ROW_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
}

export type BlockerLedgerCounts = Record<(typeof BLOCKER_ROW_TABLES_CHILD_FIRST)[number], number>;

export const EMPTY_BLOCKER_LEDGER: BlockerLedgerCounts = {
  notification: 0,
  task_activity: 0,
  blocker: 0,
  audit_event: 0,
  mutation_receipt: 0,
  outbox_event: 0,
};

/** Row counts of the blocker tables and the mutation ledger, read in one batch. */
export async function countBlockerLedger(): Promise<BlockerLedgerCounts> {
  const results = await env.DB.batch(
    BLOCKER_ROW_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table}`)),
  );
  return Object.fromEntries(
    BLOCKER_ROW_TABLES_CHILD_FIRST.map((table, index) => [
      table,
      (results[index]?.results[0] as { total: number } | undefined)?.total ?? 0,
    ]),
  ) as BlockerLedgerCounts;
}

export interface BlockerRequestOptions {
  /** Serialized as JSON unless already a string. */
  body?: unknown;
  idempotencyKey?: string;
}

/** Calls the Worker on the serving origin as `member` (same-origin `Origin` on writes). */
export function blockerApi(
  member: BlockerApiMember,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  options: BlockerRequestOptions = {},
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

/** The WIB calendar date `offsetDays` from today on the server clock (DEC-013). */
export function wibDateFromToday(offsetDays: number): string {
  return addCalendarDays(wibToday(Date.now()), offsetDays);
}

export interface SeededBlocker {
  id: string;
  taskId?: string;
  raisedByUserId?: string;
  ownerUserId?: string;
  status?: "open" | "mitigating" | "resolved";
  required?: boolean;
  critical?: boolean;
  followUpDate?: string;
  version?: number;
}

/** Inserts a blocker directly; its project comes from its task, as the guard derives it. */
export async function insertBlockerRow(seeded: SeededBlocker): Promise<void> {
  const status = seeded.status ?? "open";
  const resolved = status === "resolved";
  const raisedBy = seeded.raisedByUserId ?? BLOCKER_USERS.assignee;
  await env.DB.prepare(
    `INSERT INTO blocker
       (id, task_id, project_id, raised_by_user_id, owner_user_id, impact, next_action, follow_up_date,
        required, critical, status, resolution_reason, resolved_by_user_id, resolved_at, version)
     SELECT ?, "id", "project_id", ?, ?, 'Synthetic impact', 'Synthetic next action', ?, ?, ?, ?, ?, ?, ?, ?
     FROM task WHERE id = ?`,
  )
    .bind(
      seeded.id,
      raisedBy,
      seeded.ownerUserId ?? raisedBy,
      seeded.followUpDate ?? wibDateFromToday(7),
      seeded.required || seeded.critical ? 1 : 0,
      seeded.critical ? 1 : 0,
      status,
      resolved ? "Synthetic resolution" : null,
      resolved ? raisedBy : null,
      resolved ? "2026-12-21T09:30:00Z" : null,
      seeded.version ?? 1,
      seeded.taskId ?? BLOCKER_TASKS.t,
    )
    .run();
}

export interface StoredBlockerRow {
  project_id: string;
  raised_by_user_id: string;
  owner_user_id: string;
  impact: string;
  next_action: string;
  follow_up_date: string;
  required: number;
  critical: number;
  status: string;
  resolution_reason: string | null;
  resolved_by_user_id: string | null;
  resolved_at: string | null;
  version: number;
}

export async function readBlockerRow(id: string): Promise<StoredBlockerRow | null> {
  return env.DB.prepare(
    `SELECT project_id, raised_by_user_id, owner_user_id, impact, next_action, follow_up_date, required, critical,
            status, resolution_reason, resolved_by_user_id, resolved_at, version
     FROM blocker WHERE id = ?`,
  )
    .bind(id)
    .first<StoredBlockerRow>();
}

export interface StoredBlockerActivity {
  task_id: string;
  project_id: string;
  actor_user_id: string;
  kind: string;
  from_status: string | null;
  to_status: string | null;
  reason: string | null;
}

export async function readBlockerActivity(): Promise<StoredBlockerActivity[]> {
  const { results } = await env.DB.prepare(
    `SELECT task_id, project_id, actor_user_id, kind, from_status, to_status, reason
     FROM task_activity ORDER BY created_at, id`,
  ).all<StoredBlockerActivity>();
  return results;
}

export interface StoredBlockerNotification {
  recipient_user_id: string;
  kind: string;
  action_required: number;
  project_id: string;
  task_id: string | null;
  blocker_id: string | null;
  actor_user_id: string;
  source_version: number | null;
  dedup_key: string;
}

export async function readBlockerNotifications(): Promise<StoredBlockerNotification[]> {
  const { results } = await env.DB.prepare(
    `SELECT recipient_user_id, kind, action_required, project_id, task_id, blocker_id, actor_user_id,
            source_version, dedup_key
     FROM notification ORDER BY created_at, id`,
  ).all<StoredBlockerNotification>();
  return results;
}

/** Removes a team membership directly, as a concurrent team edit would. */
export async function removeBlockerTeamMember(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(teamId, userId).run();
}

export async function addBlockerTeamMember(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("INSERT OR IGNORE INTO team_membership (team_id, user_id) VALUES (?, ?)")
    .bind(teamId, userId)
    .run();
}
