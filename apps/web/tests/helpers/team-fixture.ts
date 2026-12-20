import { normalizeName } from "@dotteam/shared/contracts/common";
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

// Synthetic TASK-040 team, directory and invitation fixture (public
// repository: `dotteam.test` only). Teams: X Delivery, Y Engineering, Z Ops.
// - `owner`: bootstrapped owner, in no team.
// - `director`: Director in X.
// - `cto`: CTO in X and Y.
// - `staff`: Staff in X.
// - `unassigned`: active Staff in no team.
// - `suspended`: suspended Director in X (never signed in).
// - `removed`: removed Staff in no team (never signed in).
// Users are signed in once per test file; `resetTeamRows()` restores the
// seeded teams and memberships and clears projects, invitations and the
// mutation ledger between tests.

export const TEAM_IDS = Object.freeze({
  x: "team-api-x",
  y: "team-api-y",
  z: "team-api-z",
});

export const TEAM_NAMES: Readonly<Record<string, string>> = {
  [TEAM_IDS.x]: "Delivery",
  [TEAM_IDS.y]: "Engineering",
  [TEAM_IDS.z]: "Ops",
};

export const TEAM_USERS = Object.freeze({
  director: "team-user-director",
  cto: "team-user-cto",
  staff: "team-user-staff",
  unassigned: "team-user-unassigned",
  suspended: "team-user-suspended",
  removed: "team-user-removed",
});

const MEMBER_PASSWORD = "synthetic-member-passphrase-1";

interface TeamMemberSpec {
  userId: string;
  role: "director" | "cto" | "staff";
  status: "active" | "suspended" | "removed";
  teamIds: string[];
}

const MEMBERS: readonly TeamMemberSpec[] = [
  { userId: TEAM_USERS.director, role: "director", status: "active", teamIds: [TEAM_IDS.x] },
  { userId: TEAM_USERS.cto, role: "cto", status: "active", teamIds: [TEAM_IDS.x, TEAM_IDS.y] },
  { userId: TEAM_USERS.staff, role: "staff", status: "active", teamIds: [TEAM_IDS.x] },
  { userId: TEAM_USERS.unassigned, role: "staff", status: "active", teamIds: [] },
  { userId: TEAM_USERS.suspended, role: "director", status: "suspended", teamIds: [TEAM_IDS.x] },
  { userId: TEAM_USERS.removed, role: "staff", status: "removed", teamIds: [] },
];

export interface TeamApiMember {
  userId: string;
  cookie: string;
}

export interface TeamApiFixture {
  owner: TeamApiMember;
  director: TeamApiMember;
  cto: TeamApiMember;
  staff: TeamApiMember;
}

export function teamMemberName(userId: string): string {
  return `Synthetic ${userId}`;
}

export function teamMemberEmail(userId: string): string {
  return `${userId}@dotteam.test`;
}

let ipCounter = 0;
/** A fresh client IP per sign-in keeps each one in its own rate-limit bucket. */
function nextIp(): string {
  ipCounter += 1;
  return `192.0.2.${(ipCounter % 250) + 1}`;
}

async function signInCookie(email: string, password: string): Promise<string> {
  const response = await signIn({ email, password }, { ip: nextIp() });
  if (response.status !== 200) {
    throw new Error(`sign-in for ${email} failed with ${response.status}`);
  }
  return cookieHeaderFrom(response);
}

/** Every row a test may add, children first; seeded members and sessions stay. */
const TEST_ROW_TABLES_CHILD_FIRST = [
  "audit_event",
  "mutation_receipt",
  "outbox_event",
  "invitation",
  "project_team",
  "project",
  "team_membership",
] as const;

function seededTeamStatements(): D1PreparedStatement[] {
  const statements = Object.entries(TEAM_NAMES).map(([teamId, name]) =>
    env.DB.prepare(
      "INSERT INTO team (id, name, name_normalized, version, last_mutation_id) VALUES (?, ?, ?, 1, NULL)",
    ).bind(teamId, name, normalizeName(name)),
  );
  for (const { userId, teamIds } of MEMBERS) {
    for (const teamId of teamIds) {
      statements.push(
        env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
      );
    }
  }
  return statements;
}

/**
 * Restores the seeded teams (version 1) and memberships, drops teams a test
 * created, and clears projects, invitations and the mutation ledger.
 */
export async function resetTeamRows(): Promise<void> {
  await env.DB.batch([
    ...TEST_ROW_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare("DELETE FROM team"),
    ...seededTeamStatements(),
  ]);
}

/** Resets identity and domain tables, seeds teams and members, signs in the active ones. */
export async function setupTeamApiFixture(): Promise<TeamApiFixture> {
  await env.DB.prepare("DELETE FROM invitation").run();
  await resetDomainTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  const passwordHash = await (await createAuth(env).$context).password.hash(MEMBER_PASSWORD);

  const statements: D1PreparedStatement[] = [];
  for (const { userId, role, status } of MEMBERS) {
    statements.push(...memberStatements(userId, role, status, passwordHash));
  }
  await env.DB.batch(statements);
  await resetTeamRows();

  const signedIn = async (userId: string): Promise<TeamApiMember> => ({
    userId,
    cookie: await signInCookie(teamMemberEmail(userId), MEMBER_PASSWORD),
  });
  return {
    owner: {
      userId: bootstrap.userId,
      cookie: await signInCookie(TEST_OWNER.email, TEST_OWNER.password),
    },
    director: await signedIn(TEAM_USERS.director),
    cto: await signedIn(TEAM_USERS.cto),
    staff: await signedIn(TEAM_USERS.staff),
  };
}

function memberStatements(
  userId: string,
  role: TeamMemberSpec["role"],
  status: TeamMemberSpec["status"],
  passwordHash: string | null,
): D1PreparedStatement[] {
  const statements = [
    env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
      userId,
      teamMemberName(userId),
      teamMemberEmail(userId),
    ),
    env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, ?)").bind(
      `member-${userId}`,
      userId,
      role,
      status,
    ),
  ];
  if (passwordHash !== null) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES (?, ?, 'credential', ?, ?)",
      ).bind(`account-${userId}`, userId, userId, passwordHash),
    );
  }
  return statements;
}

/** Inserts extra members (no password, no teams) for directory paging, in one batch. */
export async function insertDirectoryMembers(
  members: readonly { userId: string; name: string; role: TeamMemberSpec["role"]; status: TeamMemberSpec["status"] }[],
): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  for (const { userId, name, role, status } of members) {
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        name,
        teamMemberEmail(userId),
      ),
      env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, ?)").bind(
        `member-${userId}`,
        userId,
        role,
        status,
      ),
    );
  }
  await env.DB.batch(statements);
}

/** Deletes members inserted by `insertDirectoryMembers`. */
export async function deleteDirectoryMembers(userIds: readonly string[]): Promise<void> {
  await env.DB.batch(
    userIds.flatMap((userId) => [
      env.DB.prepare("DELETE FROM member WHERE user_id = ?").bind(userId),
      env.DB.prepare("DELETE FROM user WHERE id = ?").bind(userId),
    ]),
  );
}

export interface TeamRequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  /** Serialized as JSON unless already a string. */
  body?: unknown;
  idempotencyKey?: string;
}

/** Calls the Worker on the serving origin as `member` (same-origin `Origin` on writes). */
export function teamApi(
  member: TeamApiMember,
  path: string,
  options: TeamRequestOptions = {},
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

export interface TeamProjectSeed {
  id: string;
  name: string;
  ownerUserId: string;
  teamIds: string[];
  lifecycle?: "draft" | "active" | "on_hold" | "completed" | "canceled";
}

/** Inserts projects directly (owner-eligibility fixtures), in one batch. */
export async function insertTeamProjects(
  projects: readonly TeamProjectSeed[],
  createdByUserId: string,
): Promise<void> {
  await env.DB.batch(
    projects.flatMap((seeded) => [
      env.DB.prepare(
        `INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(
        seeded.id,
        seeded.name,
        normalizeName(seeded.name),
        seeded.ownerUserId,
        createdByUserId,
        seeded.lifecycle ?? "draft",
      ),
      ...seeded.teamIds.map((teamId) =>
        env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(seeded.id, teamId),
      ),
    ]),
  );
}

export interface TeamLedgerCounts {
  teams: number;
  memberships: number;
  auditEvents: number;
  mutationReceipts: number;
  outboxEvents: number;
}

export async function countTeamLedger(): Promise<TeamLedgerCounts> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM team) AS teams,
            (SELECT COUNT(*) FROM team_membership) AS memberships,
            (SELECT COUNT(*) FROM audit_event) AS auditEvents,
            (SELECT COUNT(*) FROM mutation_receipt) AS mutationReceipts,
            (SELECT COUNT(*) FROM outbox_event) AS outboxEvents`,
  ).first<TeamLedgerCounts>();
  if (row === null) {
    throw new Error("ledger count returned no row");
  }
  return row;
}

/** Ledger right after `resetTeamRows()`: 3 teams, 5 seeded memberships, no ledger rows. */
export const SEEDED_TEAM_LEDGER: TeamLedgerCounts = Object.freeze({
  teams: 3,
  memberships: 5,
  auditEvents: 0,
  mutationReceipts: 0,
  outboxEvents: 0,
});

/** `{ name, version }` of a team, or `null`. */
export async function readTeamRow(teamId: string): Promise<{ name: string; version: number } | null> {
  return env.DB.prepare("SELECT name, version FROM team WHERE id = ?")
    .bind(teamId)
    .first<{ name: string; version: number }>();
}

/** Sorted user ids of one team. */
export async function readTeamUserIds(teamId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT user_id FROM team_membership WHERE team_id = ? ORDER BY user_id",
  )
    .bind(teamId)
    .all<{ user_id: string }>();
  return results.map((row) => row.user_id);
}

/** Inserts an invitation row directly, with a synthetic token hash. */
export async function insertInvitation(invitation: {
  id: string;
  email: string;
  role: "director" | "cto" | "staff";
  invitedByUserId: string;
  createdAt: string;
  expiresAt: string;
  status?: "pending" | "revoked";
}): Promise<void> {
  const revoked = invitation.status === "revoked";
  await env.DB.prepare(
    `INSERT INTO invitation
       (id, token_hash, email, role, status, invited_by_user_id, revoked_by_user_id, expires_at, revoked_at, last_mutation_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      invitation.id,
      `synthetic-token-hash-${invitation.id}`,
      invitation.email,
      invitation.role,
      revoked ? "revoked" : "pending",
      invitation.invitedByUserId,
      revoked ? invitation.invitedByUserId : null,
      invitation.expiresAt,
      revoked ? invitation.createdAt : null,
      crypto.randomUUID(),
      invitation.createdAt,
      invitation.createdAt,
    )
    .run();
}
