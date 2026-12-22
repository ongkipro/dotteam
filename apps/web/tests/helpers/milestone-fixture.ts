import { addDays, epochMsToInstant, toWibCalendarDate, type CalendarDate } from "@dotteam/shared";
import { normalizeName } from "@dotteam/shared/contracts/common";
import { env, exports } from "cloudflare:workers";
import { createAuth } from "../../src/lib/auth/create-auth";
import { AUTH_ORIGIN, TEST_OWNER, bootstrapTestOwner, cookieHeaderFrom, signIn } from "./auth-fixtures";
import { resetCoordinationTables } from "./db-coordination-reset";
import { resetDomainTables } from "./db-domain-reset";
import { resetExecutionTables } from "./db-execution-reset";

// Synthetic TASK-081 project-plan, milestone, health and lifecycle fixture
// (public repository: `dotteam.test` only). Teams:
// - `delivery`: Delivery
// - `design`: Design
// - `eng`: Engineering
// - `ops`: Ops (isolated team for hidden-project 404 checks)
// Users:
// - `owner`: bootstrapped owner (not in any team)
// - `directorDelivery`: Director in Delivery only
// - `directorDesign`: Director in Design only
// - `directorDual`: Director in Delivery + Design
// - `ctoEng`: CTO in Engineering only
// - `staffDelivery`: Staff in Delivery only
// - `staffOps`: Staff in Ops only (cannot see Delivery/Design/Eng projects)

export const PLAN_TEAMS = Object.freeze({
  delivery: "ms-team-delivery",
  design: "ms-team-design",
  eng: "ms-team-eng",
  ops: "ms-team-ops",
});

const TEAM_NAMES: Readonly<Record<string, string>> = {
  [PLAN_TEAMS.delivery]: "Delivery",
  [PLAN_TEAMS.design]: "Design",
  [PLAN_TEAMS.eng]: "Engineering",
  [PLAN_TEAMS.ops]: "Ops",
};

export const PLAN_USERS = Object.freeze({
  directorDelivery: "ms-user-director-delivery",
  directorDesign: "ms-user-director-design",
  directorDual: "ms-user-director-dual",
  ctoEng: "ms-user-cto-eng",
  staffDelivery: "ms-user-staff-delivery",
  staffOps: "ms-user-staff-ops",
});

const MEMBER_PASSWORD = "synthetic-plan-passphrase-1";

interface MemberSpec {
  userId: string;
  role: "director" | "cto" | "staff";
  teamIds: string[];
}

const MEMBERS: readonly MemberSpec[] = [
  { userId: PLAN_USERS.directorDelivery, role: "director", teamIds: [PLAN_TEAMS.delivery] },
  { userId: PLAN_USERS.directorDesign, role: "director", teamIds: [PLAN_TEAMS.design] },
  { userId: PLAN_USERS.directorDual, role: "director", teamIds: [PLAN_TEAMS.delivery, PLAN_TEAMS.design] },
  { userId: PLAN_USERS.ctoEng, role: "cto", teamIds: [PLAN_TEAMS.eng] },
  { userId: PLAN_USERS.staffDelivery, role: "staff", teamIds: [PLAN_TEAMS.delivery] },
  { userId: PLAN_USERS.staffOps, role: "staff", teamIds: [PLAN_TEAMS.ops] },
];

export interface PlanApiMember {
  userId: string;
  name: string;
  cookie: string;
}

export interface PlanApiFixture {
  owner: PlanApiMember;
  directorDelivery: PlanApiMember;
  directorDesign: PlanApiMember;
  directorDual: PlanApiMember;
  ctoEng: PlanApiMember;
  staffDelivery: PlanApiMember;
  staffOps: PlanApiMember;
}

export function planMemberName(userId: string): string {
  return `Synthetic ${userId}`;
}

let ipCounter = 120;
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

/** Resets all tables, seeds teams and members once per test file, signs them in. */
export async function setupPlanApiFixture(): Promise<PlanApiFixture> {
  await resetCoordinationTables();
  await resetExecutionTables();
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
  for (const { userId, role, teamIds } of MEMBERS) {
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        planMemberName(userId),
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
      ...teamIds.map((teamId) =>
        env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
      ),
    );
  }
  await env.DB.batch(statements);

  const signedIn = async (userId: string): Promise<PlanApiMember> => ({
    userId,
    name: planMemberName(userId),
    cookie: await signInCookie(`${userId}@dotteam.test`, MEMBER_PASSWORD),
  });
  return {
    owner: {
      userId: bootstrap.userId,
      name: TEST_OWNER.name,
      cookie: await signInCookie(TEST_OWNER.email, TEST_OWNER.password),
    },
    directorDelivery: await signedIn(PLAN_USERS.directorDelivery),
    directorDesign: await signedIn(PLAN_USERS.directorDesign),
    directorDual: await signedIn(PLAN_USERS.directorDual),
    ctoEng: await signedIn(PLAN_USERS.ctoEng),
    staffDelivery: await signedIn(PLAN_USERS.staffDelivery),
    staffOps: await signedIn(PLAN_USERS.staffOps),
  };
}

const PLAN_ROW_TABLES_CHILD_FIRST = [
  "notification",
  "comment_assignment",
  "handover_event",
  "handover_task",
  "handover",
  "task_dependency",
  "milestone_task",
  "project_baseline_milestone",
  "project_baseline",
  "milestone",
  "project_period_kpi",
  "project_health_override",
  "project_lifecycle_event",
  "comment",
  "project_update_revision",
  "project_update",
  "blocker",
  "task_activity",
  "task_evidence",
  "task_checklist_item",
  "task",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
  "project_team",
  "project",
] as const;

/** Clears project, execution, coordination and ledger rows; users, teams and sessions stay. */
export async function resetPlanRows(): Promise<void> {
  await env.DB.batch(PLAN_ROW_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
}

export interface PlanRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH";
  body?: unknown;
  idempotencyKey?: string | null;
}

/** Calls the Worker on the serving origin as `member` (same-origin `Origin` on writes). */
export function planApi(
  member: PlanApiMember,
  path: string,
  options: PlanRequestOptions = {},
): Promise<Response> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers = new Headers({ Cookie: member.cookie });
  if (method !== "GET") {
    headers.set("Origin", AUTH_ORIGIN);
    headers.set("Content-Type", "application/json");
  }
  if (options.idempotencyKey !== undefined && options.idempotencyKey !== null) {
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

export interface SeedPlanProjectInput {
  id: string;
  name?: string;
  ownerUserId: string;
  createdByUserId?: string;
  teamIds: string[];
  lifecycle?: "draft" | "active" | "on_hold" | "completed" | "canceled";
  reportingMode?: "finite" | "retainer";
  needsOwner?: boolean;
  requiresOwnerApproval?: boolean;
  brief?: string;
  updateCadenceDays?: number;
  createdAt?: string;
  updatedAt?: string;
}

export async function seedPlanProject(input: SeedPlanProjectInput): Promise<void> {
  const name = input.name ?? `Synthetic ${input.id}`;
  const now = epochMsToInstant(Date.now());
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO project
         (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle, reporting_mode,
          needs_owner, requires_owner_approval, brief, update_cadence_days, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      input.id,
      name,
      normalizeName(name),
      input.ownerUserId,
      input.createdByUserId ?? input.ownerUserId,
      input.lifecycle ?? "active",
      input.reportingMode ?? "finite",
      input.needsOwner ? 1 : 0,
      input.requiresOwnerApproval ? 1 : 0,
      input.brief ?? "Synthetic delivery scope.",
      input.updateCadenceDays ?? 7,
      input.createdAt ?? now,
      input.updatedAt ?? now,
    ),
    ...input.teamIds.map((teamId) =>
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(input.id, teamId),
    ),
  ]);
}

export async function seedPlanTask(input: {
  id: string;
  projectId: string;
  status?: "backlog" | "ready" | "in_progress" | "in_review" | "done" | "canceled";
  title?: string;
  createdByUserId?: string;
}): Promise<void> {
  const title = input.title ?? `Synthetic ${input.id}`;
  await env.DB.prepare(
    `INSERT INTO task (id, project_id, title, title_normalized, status, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      input.id,
      input.projectId,
      title,
      normalizeName(title),
      input.status ?? "in_progress",
      input.createdByUserId ?? PLAN_USERS.directorDelivery,
    )
    .run();
}

export async function seedPlanBlocker(input: {
  id: string;
  projectId: string;
  taskId: string;
  required?: boolean;
  critical?: boolean;
  status?: "open" | "mitigating" | "resolved";
  createdAt?: string;
  ownerUserId?: string;
}): Promise<void> {
  const now = epochMsToInstant(Date.now());
  const followUp = wibDateOffset(3);
  const owner = input.ownerUserId ?? PLAN_USERS.directorDelivery;
  await env.DB.prepare(
    `INSERT INTO blocker
       (id, project_id, task_id, status, required, critical, impact, next_action,
        owner_user_id, follow_up_date, raised_by_user_id, created_at, resolved_at, resolved_by_user_id, resolution_reason)
     VALUES (?, ?, ?, ?, ?, ?, 'Synthetic impact', 'Synthetic follow-up', ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      input.id,
      input.projectId,
      input.taskId,
      input.status ?? "open",
      input.required === false ? 0 : 1,
      input.critical ? 1 : 0,
      owner,
      followUp,
      owner,
      input.createdAt ?? now,
      input.status === "resolved" ? now : null,
      input.status === "resolved" ? owner : null,
      input.status === "resolved" ? "Resolved" : null,
    )
    .run();
}

export async function seedPlanUpdate(input: {
  id: string;
  projectId: string;
  postedAt: string;
  authorUserId?: string;
}): Promise<void> {
  const author = input.authorUserId ?? PLAN_USERS.directorDelivery;
  const periodStart = wibDateOffset(-6);
  const periodEnd = wibDateOffset(0);
  await env.DB.prepare(
    `INSERT INTO project_update
       (id, project_id, author_user_id, status, period_start, period_end, summary, summary_normalized, next_steps, posted_at, created_at)
     VALUES (?, ?, ?, 'posted', ?, ?, 'Synthetic update', 'synthetic update', 'Continue work', ?, ?)`,
  )
    .bind(input.id, input.projectId, author, periodStart, periodEnd, input.postedAt, input.postedAt)
    .run();
}

export function wibDateOffset(days: number, nowMs = Date.now()): CalendarDate {
  return toWibCalendarDate(addDays(epochMsToInstant(nowMs), days));
}

export function utcHoursAgo(hours: number, nowMs = Date.now()): string {
  return epochMsToInstant(nowMs - Math.round(hours * 3_600_000));
}

export async function readLifecycleEvents(projectId: string) {
  const result = await env.DB.prepare(
    `SELECT from_lifecycle, to_lifecycle, reason, next_review_date, deliverables_accepted, actor_user_id
     FROM project_lifecycle_event WHERE project_id = ? ORDER BY rowid ASC`,
  )
    .bind(projectId)
    .all<{
      from_lifecycle: string;
      to_lifecycle: string;
      reason: string | null;
      next_review_date: string | null;
      deliverables_accepted: number;
      actor_user_id: string;
    }>();
  return result.results;
}

export async function readHealthOverrides(projectId: string) {
  const result = await env.DB.prepare(
    `SELECT id, health, reason, actor_user_id, actor_role, created_at, expires_at
     FROM project_health_override WHERE project_id = ? ORDER BY rowid ASC`,
  )
    .bind(projectId)
    .all<{
      id: string;
      health: string;
      reason: string;
      actor_user_id: string;
      actor_role: string;
      created_at: string;
      expires_at: string;
    }>();
  return result.results;
}

export async function readBaselinesRaw(projectId: string) {
  const baselines = await env.DB.prepare(
    `SELECT id, baseline_version, reason, created_by_user_id
     FROM project_baseline WHERE project_id = ? ORDER BY baseline_version ASC`,
  )
    .bind(projectId)
    .all<{ id: string; baseline_version: number; reason: string | null; created_by_user_id: string }>();
  const rows = await env.DB.prepare(
    `SELECT pbm.project_baseline_id, pbm.milestone_id, pbm.weight, m.status
     FROM project_baseline_milestone pbm
     INNER JOIN milestone m ON m.id = pbm.milestone_id
     WHERE m.project_id = ?
     ORDER BY pbm.project_baseline_id ASC, m.target_date ASC, m.id ASC`,
  )
    .bind(projectId)
    .all<{ project_baseline_id: string; milestone_id: string; weight: number; status: string }>();
  return { baselines: baselines.results, entries: rows.results };
}

export async function readProjectTeamIds(projectId: string): Promise<string[]> {
  const result = await env.DB.prepare(
    "SELECT team_id FROM project_team WHERE project_id = ? ORDER BY team_id ASC",
  )
    .bind(projectId)
    .all<{ team_id: string }>();
  return result.results.map((row) => row.team_id);
}

export async function countLedgerRows() {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM audit_event) AS auditEvents,
            (SELECT COUNT(*) FROM mutation_receipt) AS mutationReceipts,
            (SELECT COUNT(*) FROM outbox_event) AS outboxEvents`,
  ).first<{ auditEvents: number; mutationReceipts: number; outboxEvents: number }>();
  if (row === null) {
    throw new Error("ledger count returned no row");
  }
  return row;
}
