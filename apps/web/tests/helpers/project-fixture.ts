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

// Synthetic TASK-039 project API fixture (public repository: `dotteam.test`
// only). Teams: X Delivery, Y Engineering, Z Ops, W Design.
// - `owner`: bootstrapped owner, in no team.
// - `directorX`: Director in X and W.
// - `ctoY`: CTO in Y.
// - `staffX`: Staff in X.
// - `staffZ`: Staff in Z.
// - `suspendedDirector`: suspended Director in X (never signed in).
// Users are signed in once per test file; `resetProjectRows()` clears only
// project and mutation-ledger rows between tests.

export const PROJECT_TEAMS = Object.freeze({
  x: "project-team-x",
  y: "project-team-y",
  z: "project-team-z",
  w: "project-team-w",
});

const TEAM_NAMES: Readonly<Record<string, string>> = {
  [PROJECT_TEAMS.x]: "Delivery",
  [PROJECT_TEAMS.y]: "Engineering",
  [PROJECT_TEAMS.z]: "Ops",
  [PROJECT_TEAMS.w]: "Design",
};

export const PROJECT_USERS = Object.freeze({
  directorX: "project-user-director-x",
  ctoY: "project-user-cto-y",
  staffX: "project-user-staff-x",
  staffZ: "project-user-staff-z",
  suspendedDirector: "project-user-suspended-director",
});

const MEMBER_PASSWORD = "synthetic-member-passphrase-1";

interface MemberSpec {
  userId: string;
  role: "director" | "cto" | "staff";
  status: "active" | "suspended";
  teamIds: string[];
}

const MEMBERS: readonly MemberSpec[] = [
  {
    userId: PROJECT_USERS.directorX,
    role: "director",
    status: "active",
    teamIds: [PROJECT_TEAMS.x, PROJECT_TEAMS.w],
  },
  { userId: PROJECT_USERS.ctoY, role: "cto", status: "active", teamIds: [PROJECT_TEAMS.y] },
  { userId: PROJECT_USERS.staffX, role: "staff", status: "active", teamIds: [PROJECT_TEAMS.x] },
  { userId: PROJECT_USERS.staffZ, role: "staff", status: "active", teamIds: [PROJECT_TEAMS.z] },
  {
    userId: PROJECT_USERS.suspendedDirector,
    role: "director",
    status: "suspended",
    teamIds: [PROJECT_TEAMS.x],
  },
];

export interface ProjectApiMember {
  userId: string;
  name: string;
  cookie: string;
}

export interface ProjectApiFixture {
  owner: ProjectApiMember;
  directorX: ProjectApiMember;
  ctoY: ProjectApiMember;
  staffX: ProjectApiMember;
  staffZ: ProjectApiMember;
}

export function memberName(userId: string): string {
  return `Synthetic ${userId}`;
}

let ipCounter = 0;
/** A fresh client IP per sign-in keeps each one in its own rate-limit bucket. */
function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${ipCounter % 250}`;
}

async function signInCookie(email: string, password: string): Promise<string> {
  const response = await signIn({ email, password }, { ip: nextIp() });
  if (response.status !== 200) {
    throw new Error(`sign-in for ${email} failed with ${response.status}`);
  }
  return cookieHeaderFrom(response);
}

/** Resets identity and domain tables, seeds teams and members, signs in the active ones. */
export async function setupProjectApiFixture(): Promise<ProjectApiFixture> {
  await resetDomainTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  const passwordHash = await (await createAuth(env).$context).password.hash(MEMBER_PASSWORD);

  const statements: D1PreparedStatement[] = Object.entries(TEAM_NAMES).map(([teamId, name]) =>
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(
      teamId,
      name,
      name.toLowerCase(),
    ),
  );
  for (const { userId, role, status, teamIds } of MEMBERS) {
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        memberName(userId),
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
      ...teamIds.map((teamId) =>
        env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(
          teamId,
          userId,
        ),
      ),
    );
  }
  await env.DB.batch(statements);

  const signedIn = async (userId: string): Promise<ProjectApiMember> => ({
    userId,
    name: memberName(userId),
    cookie: await signInCookie(`${userId}@dotteam.test`, MEMBER_PASSWORD),
  });
  return {
    owner: {
      userId: bootstrap.userId,
      name: TEST_OWNER.name,
      cookie: await signInCookie(TEST_OWNER.email, TEST_OWNER.password),
    },
    directorX: await signedIn(PROJECT_USERS.directorX),
    ctoY: await signedIn(PROJECT_USERS.ctoY),
    staffX: await signedIn(PROJECT_USERS.staffX),
    staffZ: await signedIn(PROJECT_USERS.staffZ),
  };
}

const PROJECT_ROW_TABLES_CHILD_FIRST = [
  "audit_event",
  "mutation_receipt",
  "outbox_event",
  "project_team",
  "project",
] as const;

/** Clears projects and the mutation ledger; members, teams and sessions stay. */
export async function resetProjectRows(): Promise<void> {
  await env.DB.batch(
    PROJECT_ROW_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}

export interface ProjectRequestOptions {
  method?: "GET" | "POST";
  /** Serialized as JSON unless already a string. */
  body?: unknown;
  idempotencyKey?: string;
}

/** Calls the Worker on the serving origin as `member` (same-origin `Origin` on POST). */
export function projectApi(
  member: ProjectApiMember,
  path: string,
  options: ProjectRequestOptions = {},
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

export interface SeededProject {
  id: string;
  name: string;
  ownerUserId: string;
  teamIds: string[];
  updatedAt: string;
  lifecycle?: "draft" | "active" | "on_hold" | "completed" | "canceled";
  needsOwner?: boolean;
}

/** Inserts projects directly (list and summary fixtures), in one batch. */
export async function insertProjects(
  projects: readonly SeededProject[],
  createdByUserId: string,
): Promise<void> {
  const statements = projects.flatMap((seeded) => [
    env.DB.prepare(
      `INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle, needs_owner, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      seeded.id,
      seeded.name,
      normalizeName(seeded.name),
      seeded.ownerUserId,
      createdByUserId,
      seeded.lifecycle ?? "draft",
      seeded.needsOwner ? 1 : 0,
      seeded.updatedAt,
    ),
    ...seeded.teamIds.map((teamId) =>
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(
        seeded.id,
        teamId,
      ),
    ),
  ]);
  await env.DB.batch(statements);
}

export interface ProjectLedgerCounts {
  projects: number;
  projectTeams: number;
  auditEvents: number;
  mutationReceipts: number;
  outboxEvents: number;
}

export async function countProjectLedger(): Promise<ProjectLedgerCounts> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM project) AS projects,
            (SELECT COUNT(*) FROM project_team) AS projectTeams,
            (SELECT COUNT(*) FROM audit_event) AS auditEvents,
            (SELECT COUNT(*) FROM mutation_receipt) AS mutationReceipts,
            (SELECT COUNT(*) FROM outbox_event) AS outboxEvents`,
  ).first<ProjectLedgerCounts>();
  if (row === null) {
    throw new Error("ledger count returned no row");
  }
  return row;
}

export const EMPTY_PROJECT_LEDGER: ProjectLedgerCounts = Object.freeze({
  projects: 0,
  projectTeams: 0,
  auditEvents: 0,
  mutationReceipts: 0,
  outboxEvents: 0,
});
