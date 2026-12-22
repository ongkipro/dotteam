import { env, exports } from "cloudflare:workers";
import { createAuth } from "../../src/lib/auth/create-auth";
import { AUTH_ORIGIN, TEST_OWNER, bootstrapTestOwner, cookieHeaderFrom, signIn } from "./auth-fixtures";
import { resetCoordinationTables } from "./db-coordination-reset";
import { resetDomainTables } from "./db-domain-reset";
import { resetExecutionTables } from "./db-execution-reset";

// Synthetic TASK-084 search and coordination fixture (public repository:
// `dotteam.test` only), shaped like the `TASK-087` isolation matrix.
// - Team Delivery: Delivery Director, Delivery Staff, Dual Staff.
// - Team Design: Design CTO, Design Staff, Dual Staff (in both teams).
// - Team Ops: Ops Staff.
// - `owner`: bootstrapped owner, in no team.
// - Projects: Shared (Delivery + Design, active), Delivery (Delivery, active),
//   Design Private (Design, active), Ops (Ops, active), Archive (Delivery,
//   completed). Every member row is backdated to 2024 so past WIB dates count.
// Records carry the search token "orbit" except the Ops project's, so a
// reader outside Delivery and Design must find nothing for "orbit".
// `resetCoordinationRows()` restores the seeded records, memberships,
// project teams, lifecycles, statuses and roles between tests.

export const COORD_TEAMS = Object.freeze({
  delivery: "coord-team-delivery",
  design: "coord-team-design",
  ops: "coord-team-ops",
});

export const COORD_USERS = Object.freeze({
  deliveryDirector: "coord-user-delivery-director",
  deliveryStaff: "coord-user-delivery-staff",
  designCto: "coord-user-design-cto",
  designStaff: "coord-user-design-staff",
  dualStaff: "coord-user-dual-staff",
  opsStaff: "coord-user-ops-staff",
});

export const COORD_PROJECTS = Object.freeze({
  shared: "coord-project-shared",
  delivery: "coord-project-delivery",
  designPrivate: "coord-project-design-private",
  ops: "coord-project-ops",
  archive: "coord-project-archive",
});

export const COORD_TASKS = Object.freeze({
  shared: "coord-task-shared",
  delivery: "coord-task-delivery",
  designPrivate: "coord-task-design-private",
  ops: "coord-task-ops",
  canceled: "coord-task-canceled",
  archive: "coord-task-archive",
});

export const COORD_MILESTONES = Object.freeze({
  shared: "coord-milestone-shared",
  designPrivate: "coord-milestone-design-private",
  excluded: "coord-milestone-excluded",
});

export const COORD_UPDATES = Object.freeze({
  sharedPosted: "coord-update-shared-posted",
  deliveryDraft: "coord-update-delivery-draft",
  designPosted: "coord-update-design-posted",
});

export const COORD_HANDOVERS = Object.freeze({
  shared: "coord-handover-shared",
  canceled: "coord-handover-canceled",
});

/** WIB calendar dates of the seeded deadlines. */
export const COORD_DATES = Object.freeze({
  /** Shared task and both milestones fall here. */
  agenda: "2099-06-24",
  /** Delivery task. */
  nextDay: "2099-06-25",
  /** Design Private task: long overdue. */
  overdue: "2020-01-01",
});

/** Every member row is created before any date the tests read. */
export const COORD_MEMBER_CREATED_AT = "2024-01-01T00:00:00Z";
/** The seeded records' `updated_at` (search order is newest change first). */
const SEEDED_AT = "2026-12-01T03:00:00Z";

const MEMBER_PASSWORD = "synthetic-member-passphrase-1";

type MemberKey = keyof typeof COORD_USERS;

const MEMBERS: readonly { key: MemberKey; role: "director" | "cto" | "staff"; teamIds: readonly string[] }[] = [
  { key: "deliveryDirector", role: "director", teamIds: [COORD_TEAMS.delivery] },
  { key: "deliveryStaff", role: "staff", teamIds: [COORD_TEAMS.delivery] },
  { key: "designCto", role: "cto", teamIds: [COORD_TEAMS.design] },
  { key: "designStaff", role: "staff", teamIds: [COORD_TEAMS.design] },
  { key: "dualStaff", role: "staff", teamIds: [COORD_TEAMS.delivery, COORD_TEAMS.design] },
  { key: "opsStaff", role: "staff", teamIds: [COORD_TEAMS.ops] },
];

interface SeedProject {
  id: string;
  name: string;
  lifecycle: "active" | "completed";
  teamIds: readonly string[];
}

const PROJECTS: readonly SeedProject[] = [
  { id: COORD_PROJECTS.shared, name: "Orbit Shared Launch", lifecycle: "active", teamIds: [COORD_TEAMS.delivery, COORD_TEAMS.design] },
  { id: COORD_PROJECTS.delivery, name: "Orbit Delivery Portal", lifecycle: "active", teamIds: [COORD_TEAMS.delivery] },
  { id: COORD_PROJECTS.designPrivate, name: "Orbit Design Secret", lifecycle: "active", teamIds: [COORD_TEAMS.design] },
  { id: COORD_PROJECTS.ops, name: "Ops Payroll", lifecycle: "active", teamIds: [COORD_TEAMS.ops] },
  { id: COORD_PROJECTS.archive, name: "Orbit Archive", lifecycle: "completed", teamIds: [COORD_TEAMS.delivery] },
];

interface SeedTask {
  id: string;
  projectId: string;
  title: string;
  status: "ready" | "in_progress" | "done" | "canceled";
  assignee: string | null;
  dueDate: string | null;
}

const TASKS: readonly SeedTask[] = [
  { id: COORD_TASKS.shared, projectId: COORD_PROJECTS.shared, title: "Orbit shared task", status: "in_progress", assignee: COORD_USERS.dualStaff, dueDate: COORD_DATES.agenda },
  { id: COORD_TASKS.delivery, projectId: COORD_PROJECTS.delivery, title: "Orbit delivery task", status: "ready", assignee: COORD_USERS.dualStaff, dueDate: COORD_DATES.nextDay },
  { id: COORD_TASKS.designPrivate, projectId: COORD_PROJECTS.designPrivate, title: "Orbit secret task", status: "in_progress", assignee: COORD_USERS.dualStaff, dueDate: COORD_DATES.overdue },
  { id: COORD_TASKS.ops, projectId: COORD_PROJECTS.ops, title: "Payroll run", status: "in_progress", assignee: COORD_USERS.opsStaff, dueDate: COORD_DATES.agenda },
  { id: COORD_TASKS.canceled, projectId: COORD_PROJECTS.delivery, title: "Orbit canceled task", status: "canceled", assignee: null, dueDate: COORD_DATES.agenda },
  { id: COORD_TASKS.archive, projectId: COORD_PROJECTS.archive, title: "Orbit archive task", status: "done", assignee: COORD_USERS.deliveryStaff, dueDate: null },
];

export interface CoordinationApiMember {
  userId: string;
  name: string;
  cookie: string;
}

export type CoordinationApiFixture = Record<MemberKey | "owner", CoordinationApiMember>;

export function coordinationMemberName(userId: string): string {
  return `Synthetic ${userId}`;
}

let ipCounter = 60;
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

/** Resets every table, seeds the fixture and signs in every member. */
export async function setupCoordinationApiFixture(): Promise<CoordinationApiFixture> {
  await resetCoordinationTables();
  await resetExecutionTables();
  await resetDomainTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  ownerUserId = bootstrap.userId;
  const passwordHash = await (await createAuth(env).$context).password.hash(MEMBER_PASSWORD);

  const statements: D1PreparedStatement[] = Object.entries(COORD_TEAMS).map(([name, teamId]) =>
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(teamId, `Team ${name}`, `team ${name}`),
  );
  for (const { key, role } of MEMBERS) {
    const userId = COORD_USERS[key];
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
        userId,
        coordinationMemberName(userId),
        `${userId}@dotteam.test`,
      ),
      env.DB.prepare(
        "INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES (?, ?, 'credential', ?, ?)",
      ).bind(`account-${userId}`, userId, userId, passwordHash),
      env.DB.prepare("INSERT INTO member (id, user_id, role, status, created_at) VALUES (?, ?, ?, 'active', ?)").bind(
        `member-${userId}`,
        userId,
        role,
        COORD_MEMBER_CREATED_AT,
      ),
    );
  }
  for (const seeded of PROJECTS) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(seeded.id, seeded.name, seeded.name.toLowerCase(), ownerUserId, ownerUserId, seeded.lifecycle, SEEDED_AT, SEEDED_AT),
    );
  }
  await env.DB.batch(statements);
  await resetCoordinationRows();

  const signedIn = async (key: MemberKey): Promise<CoordinationApiMember> => ({
    userId: COORD_USERS[key],
    name: coordinationMemberName(COORD_USERS[key]),
    cookie: await signInCookie(`${COORD_USERS[key]}@dotteam.test`, MEMBER_PASSWORD),
  });
  return {
    owner: { userId: ownerUserId, name: TEST_OWNER.name, cookie: await signInCookie(TEST_OWNER.email, TEST_OWNER.password) },
    deliveryDirector: await signedIn("deliveryDirector"),
    deliveryStaff: await signedIn("deliveryStaff"),
    designCto: await signedIn("designCto"),
    designStaff: await signedIn("designStaff"),
    dualStaff: await signedIn("dualStaff"),
    opsStaff: await signedIn("opsStaff"),
  };
}

const RECORD_TABLES_CHILD_FIRST = [
  "notification",
  "handover_event",
  "handover_task",
  "handover",
  "milestone_task",
  "milestone",
  "project_lifecycle_event",
  "project_update_task",
  "project_update_revision",
  "project_update",
  "daily_checkin_task",
  "daily_checkin",
  "task_activity",
  "blocker",
  "task",
] as const;

/**
 * Clears and reseeds tasks, milestones, updates and handovers, and puts back
 * every team membership, project team, project lifecycle, member status and
 * role a test may have changed. Tests that add teams remove them themselves.
 */
export async function resetCoordinationRows(): Promise<void> {
  const statements: D1PreparedStatement[] = [
    ...RECORD_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare("DELETE FROM project_team"),
    env.DB.prepare("DELETE FROM team_membership"),
  ];
  for (const seeded of PROJECTS) {
    statements.push(
      env.DB.prepare("UPDATE project SET lifecycle = ?, updated_at = ? WHERE id = ?").bind(seeded.lifecycle, SEEDED_AT, seeded.id),
      ...seeded.teamIds.map((teamId) =>
        env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(seeded.id, teamId),
      ),
    );
  }
  for (const { key, role, teamIds } of MEMBERS) {
    statements.push(
      env.DB.prepare("UPDATE member SET role = ?, status = 'active' WHERE user_id = ?").bind(role, COORD_USERS[key]),
      ...teamIds.map((teamId) =>
        env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, COORD_USERS[key]),
      ),
    );
  }
  for (const seeded of TASKS) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, assignee_user_id, created_by_user_id, due_date, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        seeded.id,
        seeded.projectId,
        seeded.title,
        seeded.title.toLowerCase(),
        seeded.status,
        seeded.assignee,
        ownerUserId,
        seeded.dueDate,
        SEEDED_AT,
        SEEDED_AT,
      ),
    );
  }
  statements.push(
    env.DB.prepare(
      `INSERT INTO milestone (id, project_id, name, name_normalized, weight, target_date, status, created_by_user_id, created_at, updated_at)
       VALUES (?, ?, 'Orbit shared milestone', 'orbit shared milestone', 1, ?, 'active', ?, ?, ?),
              (?, ?, 'Orbit secret milestone', 'orbit secret milestone', 1, ?, 'active', ?, ?, ?),
              (?, ?, 'Orbit excluded milestone', 'orbit excluded milestone', 1, ?, 'excluded', ?, ?, ?)`,
    ).bind(
      COORD_MILESTONES.shared, COORD_PROJECTS.shared, COORD_DATES.agenda, ownerUserId, SEEDED_AT, SEEDED_AT,
      COORD_MILESTONES.designPrivate, COORD_PROJECTS.designPrivate, COORD_DATES.agenda, ownerUserId, SEEDED_AT, SEEDED_AT,
      COORD_MILESTONES.excluded, COORD_PROJECTS.delivery, COORD_DATES.agenda, ownerUserId, SEEDED_AT, SEEDED_AT,
    ),
    env.DB.prepare(
      `INSERT INTO project_update (id, project_id, author_user_id, status, period_start, period_end, summary, summary_normalized, posted_at, created_at, updated_at)
       VALUES (?, ?, ?, 'posted', '2026-11-23', '2026-11-29', 'Orbit shared update: launch checklist ready', 'orbit shared update: launch checklist ready', ?, ?, ?),
              (?, ?, ?, 'draft', '2026-11-23', '2026-11-29', 'Orbit draft update never matches', 'orbit draft update never matches', NULL, ?, ?),
              (?, ?, ?, 'posted', '2026-11-23', '2026-11-29', 'Orbit secret design update', 'orbit secret design update', ?, ?, ?)`,
    ).bind(
      COORD_UPDATES.sharedPosted, COORD_PROJECTS.shared, COORD_USERS.deliveryDirector, SEEDED_AT, SEEDED_AT, SEEDED_AT,
      COORD_UPDATES.deliveryDraft, COORD_PROJECTS.delivery, COORD_USERS.deliveryDirector, SEEDED_AT, SEEDED_AT,
      COORD_UPDATES.designPosted, COORD_PROJECTS.designPrivate, COORD_USERS.designCto, SEEDED_AT, SEEDED_AT, SEEDED_AT,
    ),
    env.DB.prepare(
      `INSERT INTO handover (id, project_id, title, title_normalized, sending_team_id, receiving_team_id, custody_team_id,
         status, created_by_user_id, offered_at, created_at, updated_at)
       VALUES (?, ?, 'Orbit design handover', 'orbit design handover', ?, ?, ?, 'offered', ?, ?, ?, ?),
              (?, ?, 'Orbit canceled handover', 'orbit canceled handover', ?, ?, ?, 'canceled', ?, NULL, ?, ?)`,
    ).bind(
      COORD_HANDOVERS.shared, COORD_PROJECTS.shared, COORD_TEAMS.delivery, COORD_TEAMS.design, COORD_TEAMS.delivery,
      COORD_USERS.deliveryStaff, SEEDED_AT, SEEDED_AT, SEEDED_AT,
      COORD_HANDOVERS.canceled, COORD_PROJECTS.shared, COORD_TEAMS.delivery, COORD_TEAMS.design, COORD_TEAMS.delivery,
      COORD_USERS.deliveryStaff, SEEDED_AT, SEEDED_AT,
    ),
  );
  await env.DB.batch(statements);
}

/** Calls the Worker on the serving origin as `member` with a GET. */
export function coordinationApi(member: CoordinationApiMember, path: string): Promise<Response> {
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, { method: "GET", headers: { Cookie: member.cookie } });
}

export async function removeTeamMembership(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(teamId, userId).run();
}

export async function setMemberStatus(userId: string, status: "active" | "suspended"): Promise<void> {
  await env.DB.prepare("UPDATE member SET status = ? WHERE user_id = ?").bind(status, userId).run();
}

export async function setMemberRole(userId: string, role: "director" | "cto" | "staff"): Promise<void> {
  await env.DB.prepare("UPDATE member SET role = ? WHERE user_id = ?").bind(role, userId).run();
}
