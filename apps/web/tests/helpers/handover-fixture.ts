import { env, exports } from "cloudflare:workers";
import { createAuth } from "../../src/lib/auth/create-auth";
import { AUTH_ORIGIN, TEST_OWNER, bootstrapTestOwner, cookieHeaderFrom, signIn } from "./auth-fixtures";
import { resetCoordinationTables } from "./db-coordination-reset";
import { resetDomainTables } from "./db-domain-reset";
import { resetExecutionTables } from "./db-execution-reset";

// Synthetic TASK-082 handover API fixture (public repository: `dotteam.test`
// only).
// - Team Send (sending): Director S, Staff S (the usual draft creator).
// - Team Recv (receiving): Director R, CTO R, Staff R.
// - Team Third: Staff T (sees project P through Third, leads nothing).
// - Team Out: Staff O (sees only project H).
// - Team Idle: exists, participates in no project.
// - `owner`: bootstrapped owner, in no team.
// - Project P (active, owned by `owner`) on Send, Recv and Third: tasks T1, T2.
// - Project H (active, owned by `owner`) on Out only: task TH (hidden from P's members).
// Users sign in once per test file; `resetHandoverRows()` clears handover,
// notification and ledger rows and restores memberships, project teams,
// project lifecycles, member statuses and roles between tests.

export const HANDOVER_TEAMS = Object.freeze({
  send: "handover-team-send",
  recv: "handover-team-recv",
  third: "handover-team-third",
  out: "handover-team-out",
  idle: "handover-team-idle",
});

export const HANDOVER_USERS = Object.freeze({
  sendDirector: "handover-user-send-director",
  sendStaff: "handover-user-send-staff",
  recvDirector: "handover-user-recv-director",
  recvCto: "handover-user-recv-cto",
  recvStaff: "handover-user-recv-staff",
  thirdStaff: "handover-user-third-staff",
  outStaff: "handover-user-out-staff",
});

export const HANDOVER_PROJECTS = Object.freeze({ p: "handover-project-p", hidden: "handover-project-h" });

export const HANDOVER_TASKS = Object.freeze({
  t1: "handover-task-t1",
  t2: "handover-task-t2",
  hidden: "handover-task-th",
});

const MEMBER_PASSWORD = "synthetic-member-passphrase-1";

type MemberKey = keyof typeof HANDOVER_USERS;

const MEMBERS: readonly { key: MemberKey; role: "director" | "cto" | "staff"; teamId: string }[] = [
  { key: "sendDirector", role: "director", teamId: HANDOVER_TEAMS.send },
  { key: "sendStaff", role: "staff", teamId: HANDOVER_TEAMS.send },
  { key: "recvDirector", role: "director", teamId: HANDOVER_TEAMS.recv },
  { key: "recvCto", role: "cto", teamId: HANDOVER_TEAMS.recv },
  { key: "recvStaff", role: "staff", teamId: HANDOVER_TEAMS.recv },
  { key: "thirdStaff", role: "staff", teamId: HANDOVER_TEAMS.third },
  { key: "outStaff", role: "staff", teamId: HANDOVER_TEAMS.out },
];

const PROJECT_TEAMS: readonly [projectId: string, teamId: string][] = [
  [HANDOVER_PROJECTS.p, HANDOVER_TEAMS.send],
  [HANDOVER_PROJECTS.p, HANDOVER_TEAMS.recv],
  [HANDOVER_PROJECTS.p, HANDOVER_TEAMS.third],
  [HANDOVER_PROJECTS.hidden, HANDOVER_TEAMS.out],
];

export interface HandoverApiMember {
  userId: string;
  name: string;
  cookie: string;
}

export type HandoverApiFixture = Record<MemberKey | "owner", HandoverApiMember>;

export function handoverMemberName(userId: string): string {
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

/** Resets every table, seeds teams, members, projects and tasks, and signs in every member. */
export async function setupHandoverApiFixture(): Promise<HandoverApiFixture> {
  await resetCoordinationTables();
  await resetExecutionTables();
  await resetDomainTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  const ownerId = bootstrap.userId;
  const passwordHash = await (await createAuth(env).$context).password.hash(MEMBER_PASSWORD);

  const statements: D1PreparedStatement[] = Object.entries(HANDOVER_TEAMS).map(([name, teamId]) =>
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(
      teamId,
      `Team ${name}`,
      `team ${name}`,
    ),
  );
  for (const { key, role } of MEMBERS) {
    const userId = HANDOVER_USERS[key];
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        handoverMemberName(userId),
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
  for (const projectId of Object.values(HANDOVER_PROJECTS)) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle) VALUES (?, ?, ?, ?, ?, 'active')",
      ).bind(projectId, `Synthetic ${projectId}`, `synthetic ${projectId}`, ownerId, ownerId),
    );
  }
  for (const [taskId, projectId] of [
    [HANDOVER_TASKS.t1, HANDOVER_PROJECTS.p],
    [HANDOVER_TASKS.t2, HANDOVER_PROJECTS.p],
    [HANDOVER_TASKS.hidden, HANDOVER_PROJECTS.hidden],
  ] as const) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, created_by_user_id)
         VALUES (?, ?, ?, ?, 'in_progress', ?)`,
      ).bind(taskId, projectId, `Synthetic ${taskId}`, `synthetic ${taskId}`, ownerId),
    );
  }
  await env.DB.batch(statements);
  await resetHandoverRows();

  const signedIn = async (key: MemberKey): Promise<HandoverApiMember> => ({
    userId: HANDOVER_USERS[key],
    name: handoverMemberName(HANDOVER_USERS[key]),
    cookie: await signInCookie(`${HANDOVER_USERS[key]}@dotteam.test`, MEMBER_PASSWORD),
  });
  return {
    owner: { userId: ownerId, name: TEST_OWNER.name, cookie: await signInCookie(TEST_OWNER.email, TEST_OWNER.password) },
    sendDirector: await signedIn("sendDirector"),
    sendStaff: await signedIn("sendStaff"),
    recvDirector: await signedIn("recvDirector"),
    recvCto: await signedIn("recvCto"),
    recvStaff: await signedIn("recvStaff"),
    thirdStaff: await signedIn("thirdStaff"),
    outStaff: await signedIn("outStaff"),
  };
}

const HANDOVER_ROWS_CHILD_FIRST = [
  "notification",
  "handover_event",
  "handover_task",
  "handover",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
] as const;

/**
 * Clears handovers, notifications and the mutation ledger, and puts back every
 * team membership, project team, project lifecycle, member status and member
 * role a test may have changed.
 */
export async function resetHandoverRows(): Promise<void> {
  await env.DB.batch([
    ...HANDOVER_ROWS_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare("DELETE FROM project_team"),
    ...PROJECT_TEAMS.map(([projectId, teamId]) =>
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(projectId, teamId),
    ),
    env.DB.prepare("DELETE FROM team_membership"),
    ...MEMBERS.map(({ key, teamId }) =>
      env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, HANDOVER_USERS[key]),
    ),
    env.DB.prepare("UPDATE project SET lifecycle = 'active'"),
    env.DB.prepare("UPDATE member SET status = 'active'"),
    ...MEMBERS.map(({ key, role }) =>
      env.DB.prepare("UPDATE member SET role = ? WHERE user_id = ?").bind(role, HANDOVER_USERS[key]),
    ),
  ]);
}

export interface HandoverRequestOptions {
  body?: unknown;
  idempotencyKey?: string;
}

/** Calls the Worker on the serving origin as `member` (same-origin `Origin` on writes). */
export function handoverApi(
  member: HandoverApiMember,
  method: "GET" | "POST" | "PATCH",
  path: string,
  options: HandoverRequestOptions = {},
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

export function projectHandoversPath(projectId: string = HANDOVER_PROJECTS.p): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/handovers`;
}

export function handoverPath(handoverId: string, action?: string): string {
  return `/api/v1/handovers/${encodeURIComponent(handoverId)}${action === undefined ? "" : `/${action}`}`;
}

/** A valid create body from Send to Recv linking T1. */
export function draftBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: "Synthetic design handover",
    sendingTeamId: HANDOVER_TEAMS.send,
    receivingTeamId: HANDOVER_TEAMS.recv,
    deliverables: "Synthetic deliverables",
    acceptanceCriteria: "Synthetic criteria",
    pendingItems: "",
    taskIds: [HANDOVER_TASKS.t1],
    ...overrides,
  };
}

export interface SeededHandover {
  id: string;
  status?: "draft" | "offered" | "changes_requested" | "acknowledged" | "closed" | "canceled";
  createdByUserId?: string;
  createdAt?: string;
  projectId?: string;
  sendingTeamId?: string;
  receivingTeamId?: string;
  version?: number;
}

/** Inserts a handover directly (list and authority fixtures); custody and instants follow the status CHECKs. */
export async function insertHandoverRow(seeded: SeededHandover): Promise<void> {
  const status = seeded.status ?? "draft";
  const sending = seeded.sendingTeamId ?? HANDOVER_TEAMS.send;
  const receiving = seeded.receivingTeamId ?? HANDOVER_TEAMS.recv;
  const createdAt = seeded.createdAt ?? "2026-12-21T09:00:00Z";
  const receiverCustody = status === "acknowledged" || status === "closed";
  await env.DB.prepare(
    `INSERT INTO handover (id, project_id, title, title_normalized, sending_team_id, receiving_team_id, custody_team_id,
       status, created_by_user_id, offered_at, acknowledged_at, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      seeded.id,
      seeded.projectId ?? HANDOVER_PROJECTS.p,
      `Synthetic ${seeded.id}`,
      `synthetic ${seeded.id}`,
      sending,
      receiving,
      receiverCustody ? receiving : sending,
      status,
      seeded.createdByUserId ?? HANDOVER_USERS.sendStaff,
      status === "draft" ? null : createdAt,
      receiverCustody ? createdAt : null,
      seeded.version ?? 1,
      createdAt,
      createdAt,
    )
    .run();
}

export interface StoredHandoverRow {
  status: string;
  custody_team_id: string;
  version: number;
  offered_at: string | null;
  acknowledged_at: string | null;
  title: string;
  title_normalized: string;
}

export async function readHandoverRow(id: string): Promise<StoredHandoverRow | null> {
  return env.DB.prepare(
    "SELECT status, custody_team_id, version, offered_at, acknowledged_at, title, title_normalized FROM handover WHERE id = ?",
  )
    .bind(id)
    .first<StoredHandoverRow>();
}

export interface StoredHandoverNotification {
  recipient_user_id: string;
  kind: string;
  actor_user_id: string | null;
  handover_id: string | null;
  project_id: string;
  source_version: number | null;
}

/** Every notification, ordered by kind, version and recipient. */
export async function readHandoverNotifications(): Promise<StoredHandoverNotification[]> {
  const { results } = await env.DB.prepare(
    `SELECT recipient_user_id, kind, actor_user_id, handover_id, project_id, source_version FROM notification
     ORDER BY source_version, kind, recipient_user_id`,
  ).all<StoredHandoverNotification>();
  return results;
}

/** Event kinds of one handover in log order. */
export async function readHandoverEventKinds(handoverId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT kind FROM handover_event WHERE handover_id = ? ORDER BY created_at, rowid",
  )
    .bind(handoverId)
    .all<{ kind: string }>();
  return results.map((row) => row.kind);
}

export const HANDOVER_LEDGER_TABLES = [
  "handover",
  "handover_task",
  "handover_event",
  "notification",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
] as const;
export type HandoverLedgerCounts = Record<(typeof HANDOVER_LEDGER_TABLES)[number], number>;

export async function countHandoverLedger(): Promise<HandoverLedgerCounts> {
  const results = await env.DB.batch(
    HANDOVER_LEDGER_TABLES.map((table) => env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table}`)),
  );
  return Object.fromEntries(
    HANDOVER_LEDGER_TABLES.map((table, index) => [
      table,
      (results[index]?.results[0] as { total: number } | undefined)?.total ?? 0,
    ]),
  ) as HandoverLedgerCounts;
}

export async function removeTeamMember(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(teamId, userId).run();
}

export async function removeProjectTeam(projectId: string, teamId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM project_team WHERE project_id = ? AND team_id = ?").bind(projectId, teamId).run();
}

export async function setProjectLifecycle(projectId: string, lifecycle: string): Promise<void> {
  await env.DB.prepare("UPDATE project SET lifecycle = ? WHERE id = ?").bind(lifecycle, projectId).run();
}
