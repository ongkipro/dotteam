import { normalizeName } from "@dotteam/shared/contracts/common";
import { env, exports } from "cloudflare:workers";
import { createAuth } from "../../src/lib/auth/create-auth";
import {
  AUTH_ORIGIN,
  TEST_OWNER,
  bootstrapTestOwner,
  cookieHeaderFrom,
  postAuth,
  signIn,
} from "./auth-fixtures";
import { resetDomainTables } from "./db-domain-reset";

// Synthetic TASK-051 member administration fixture (public repository:
// `dotteam.test` only). Teams: X Delivery, Y Engineering.
// - `owner`: bootstrapped owner, in no team (signed in once per file).
// - `director`: Director in X.
// - `cto`: CTO in X and Y.
// - `staff`: Staff in X.
// - `leaderY`: Director in Y only.
// - `bystander`: Staff in Y (rows that must stay untouched).
// `resetMemberAdminRows()` restores every seeded membership (role, status,
// version 1), team and team membership, the owner's `owner` role (a test may
// demote it), and clears projects, sessions other than the owner's, reset rows
// and the mutation ledger between tests.

export const MA_TEAMS = Object.freeze({ x: "ma-team-x", y: "ma-team-y" });

const TEAM_NAMES: Readonly<Record<string, string>> = {
  [MA_TEAMS.x]: "Delivery",
  [MA_TEAMS.y]: "Engineering",
};

export const MA_USERS = Object.freeze({
  director: "ma-user-director",
  cto: "ma-user-cto",
  staff: "ma-user-staff",
  leaderY: "ma-user-leader-y",
  bystander: "ma-user-bystander",
});

export const MA_PASSWORD = "synthetic-member-passphrase-1";

interface SeededMember {
  userId: string;
  role: "director" | "cto" | "staff";
  teamIds: string[];
}

const MEMBERS: readonly SeededMember[] = [
  { userId: MA_USERS.director, role: "director", teamIds: [MA_TEAMS.x] },
  { userId: MA_USERS.cto, role: "cto", teamIds: [MA_TEAMS.x, MA_TEAMS.y] },
  { userId: MA_USERS.staff, role: "staff", teamIds: [MA_TEAMS.x] },
  { userId: MA_USERS.leaderY, role: "director", teamIds: [MA_TEAMS.y] },
  { userId: MA_USERS.bystander, role: "staff", teamIds: [MA_TEAMS.y] },
];

export function memberEmail(userId: string): string {
  return `${userId}@dotteam.test`;
}

export function memberName(userId: string): string {
  return `Synthetic ${userId}`;
}

export function memberRowId(userId: string): string {
  return `member-${userId}`;
}

let ipCounter = 0;
/** A fresh client IP per auth call keeps each one in its own rate-limit bucket. */
export function nextMemberAdminIp(): string {
  ipCounter += 1;
  return `198.18.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
}

async function signInCookie(email: string, password: string): Promise<string> {
  const response = await signIn({ email, password }, { ip: nextMemberAdminIp() });
  if (response.status !== 200) {
    throw new Error(`sign-in for ${email} failed with ${response.status}`);
  }
  return cookieHeaderFrom(response);
}

/** Signs a seeded member in and returns the Cookie header. */
export function signInMember(userId: string): Promise<string> {
  return signInCookie(memberEmail(userId), MA_PASSWORD);
}

export interface MemberAdminFixture {
  ownerUserId: string;
  ownerCookie: string;
}

/** Resets identity and domain tables, seeds members and teams, signs the owner in. */
export async function setupMemberAdminFixture(): Promise<MemberAdminFixture> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM invitation"),
    env.DB.prepare("DELETE FROM verification"),
    env.DB.prepare("DELETE FROM auth_rate_limit"),
  ]);
  await resetDomainTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  const passwordHash = await (await createAuth(env).$context).password.hash(MA_PASSWORD);
  await env.DB.batch(
    MEMBERS.flatMap(({ userId, role }) => [
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        memberName(userId),
        memberEmail(userId),
      ),
      env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, 'active')").bind(
        memberRowId(userId),
        userId,
        role,
      ),
      env.DB.prepare(
        "INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES (?, ?, 'credential', ?, ?)",
      ).bind(`account-${userId}`, userId, userId, passwordHash),
    ]),
  );
  const ownerCookie = await signInCookie(TEST_OWNER.email, TEST_OWNER.password);
  const fixture = { ownerUserId: bootstrap.userId, ownerCookie };
  await resetMemberAdminRows(fixture);
  return fixture;
}

/** Restores seeded memberships, teams and team memberships; clears everything a test adds. */
export async function resetMemberAdminRows(fixture: MemberAdminFixture): Promise<void> {
  await env.DB.batch([
    ...["audit_event", "mutation_receipt", "outbox_event", "project_team", "project", "team_membership", "team", "verification"].map(
      (table) => env.DB.prepare(`DELETE FROM ${table}`),
    ),
    env.DB.prepare("DELETE FROM session WHERE user_id <> ?").bind(fixture.ownerUserId),
    env.DB.prepare("UPDATE member SET role = 'owner', status = 'active' WHERE user_id = ?").bind(fixture.ownerUserId),
    ...MEMBERS.map(({ userId, role }) =>
      env.DB.prepare(
        "UPDATE member SET role = ?, status = 'active', version = 1, last_mutation_id = NULL WHERE user_id = ?",
      ).bind(role, userId),
    ),
    ...Object.entries(TEAM_NAMES).map(([teamId, name]) =>
      env.DB.prepare(
        "INSERT INTO team (id, name, name_normalized, version, last_mutation_id) VALUES (?, ?, ?, 1, NULL)",
      ).bind(teamId, name, normalizeName(name)),
    ),
    ...MEMBERS.flatMap(({ userId, teamIds }) =>
      teamIds.map((teamId) =>
        env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
      ),
    ),
  ]);
}

export interface MemberAdminRequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  /** Serialized as JSON unless already a string. */
  body?: unknown;
  idempotencyKey?: string;
}

/** Calls the Worker on the serving origin with `cookie` (same-origin `Origin` on writes). */
export function memberAdminApi(
  cookie: string,
  path: string,
  options: MemberAdminRequestOptions = {},
): Promise<Response> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers = new Headers({ Cookie: cookie });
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

export type ProjectLifecycleSeed = "draft" | "active" | "on_hold" | "completed" | "canceled";

export interface MemberAdminProjectSeed {
  id: string;
  name: string;
  ownerUserId: string;
  teamIds: string[];
  lifecycle?: ProjectLifecycleSeed;
  needsOwner?: boolean;
}

/** Inserts projects directly with fixture lifecycles, in one batch. */
export async function insertMemberAdminProjects(
  projects: readonly MemberAdminProjectSeed[],
  createdByUserId: string,
): Promise<void> {
  await env.DB.batch(
    projects.flatMap((seeded) => [
      env.DB.prepare(
        `INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle, needs_owner)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        seeded.id,
        seeded.name,
        normalizeName(seeded.name),
        seeded.ownerUserId,
        createdByUserId,
        seeded.lifecycle ?? "draft",
        seeded.needsOwner === true ? 1 : 0,
      ),
      ...seeded.teamIds.map((teamId) =>
        env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(seeded.id, teamId),
      ),
    ]),
  );
}

export interface MemberAdminProjectRow {
  id: string;
  owner_user_id: string;
  needs_owner: number;
  lifecycle: string;
  version: number;
}

export async function readMemberAdminProjects(): Promise<MemberAdminProjectRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, owner_user_id, needs_owner, lifecycle, version FROM project ORDER BY id",
  ).all<MemberAdminProjectRow>();
  return results;
}

export interface MemberRow {
  role: string;
  status: string;
  version: number;
}

export async function readMemberRow(userId: string): Promise<MemberRow | null> {
  return env.DB.prepare("SELECT role, status, version FROM member WHERE user_id = ?")
    .bind(userId)
    .first<MemberRow>();
}

/** Row counts of one user's sessions, reset rows and team memberships. */
export async function countUserAccessRows(
  userId: string,
): Promise<{ sessions: number; resetRows: number; teamMemberships: number }> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM session WHERE user_id = ?1) AS sessions,
            (SELECT COUNT(*) FROM verification WHERE value = ?1) AS resetRows,
            (SELECT COUNT(*) FROM team_membership WHERE user_id = ?1) AS teamMemberships`,
  )
    .bind(userId)
    .first<{ sessions: number; resetRows: number; teamMemberships: number }>();
  if (row === null) {
    throw new Error("access row count returned no row");
  }
  return row;
}

/**
 * Every row a member command may change, in a stable order: memberships,
 * projects, team memberships, sessions, reset rows and the ledger counts.
 */
export async function snapshotMemberAdminTables(): Promise<Record<string, unknown[]>> {
  const queries: Record<string, string> = {
    member: "SELECT * FROM member ORDER BY id",
    project: "SELECT * FROM project ORDER BY id",
    projectTeam: "SELECT * FROM project_team ORDER BY project_id, team_id",
    teamMembership: "SELECT * FROM team_membership ORDER BY team_id, user_id",
    session: "SELECT id, user_id, expires_at FROM session ORDER BY id",
    verification: "SELECT * FROM verification ORDER BY id",
    ledger: `SELECT (SELECT COUNT(*) FROM audit_event) AS audit, (SELECT COUNT(*) FROM mutation_receipt) AS receipts,
                    (SELECT COUNT(*) FROM outbox_event) AS outbox`,
  };
  const names = Object.keys(queries);
  const results = await env.DB.batch(names.map((name) => env.DB.prepare(queries[name] ?? "")));
  return Object.fromEntries(names.map((name, index) => [name, results[index]?.results ?? []]));
}

/** Issues an owner recovery link for `userId` and returns its token. */
export async function issueRecoveryToken(ownerCookie: string, userId: string): Promise<string> {
  const response = await postAuth("/recovery/issue", { userId }, { ip: nextMemberAdminIp(), cookie: ownerCookie });
  if (response.status !== 200) {
    throw new Error(`recovery issue for ${userId} failed with ${response.status}`);
  }
  const { resetUrl } = (await response.json()) as { resetUrl: string };
  const token = new URLSearchParams(new URL(resetUrl).hash.slice(1)).get("token");
  if (!token) {
    throw new Error("recovery hand-off URL carries no token");
  }
  return token;
}

/** Redeems a recovery token through `/api/auth/reset-password`. */
export function redeemRecoveryToken(token: string): Promise<Response> {
  return postAuth(
    "/reset-password",
    { token, newPassword: "synthetic-recovered-passphrase-2" },
    { ip: nextMemberAdminIp() },
  );
}
