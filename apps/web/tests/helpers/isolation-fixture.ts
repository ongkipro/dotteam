import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { AUTH_ORIGIN, TEST_OWNER, cookieHeaderFrom, signIn } from "./auth-fixtures";
import {
  COORD_HANDOVERS,
  COORD_MILESTONES,
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_UPDATES,
  COORD_USERS,
  resetCoordinationRows,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "./coordination-fixture";
import { PROCESS_TABLES_CHILD_FIRST, resetProcessTables } from "./db-process-reset";
import { deleteAllObjects, sendUpload, syntheticPng, type UploadedFileBody } from "./files-fixtures";
import {
  ISOLATION_ABSENT_PROCESS_TARGETS,
  ISOLATION_PROCESS_TARGETS,
  isolationProcessStatements,
  type IsolationProcessTargets,
} from "./isolation-process-rows";

// TASK-087 cross-team isolation fixture (AC-01, AC-02, AC-14, AC-INT-02,
// AC-INT-12; synthetic `dotteam.test` data only). It extends the TASK-084
// coordination fixture, whose personas are the isolation matrix:
// - `owner` (no team), Delivery Director, Delivery Staff, Design CTO,
//   Design Staff, Dual Staff (Delivery + Design), Ops Staff (Ops only);
// - Shared project (Delivery + Design), Delivery project, Design Private
//   project (Design only), Ops project, Archive project (Delivery, completed).
// On top it seeds, for the Shared and the Design Private project each, one
// record of every kind a Batch 01–03 route names by id (second task and
// dependency, comment with an open assignment, blocker, checklist item,
// file evidence, KPI, handover, notification), plus a strategic Shared
// project (`requires_owner_approval`) with an approved baseline v1, and a
// daily check-in of Dual Staff that lists one task of each project. The four
// optional modules are on, with one row of each of their records per side
// (`isolation-process-rows.ts`, TASK-137).
// Every record is written with direct SQL except the two attachments, which
// the owner uploads through `POST /api/v1/files` (real R2 objects).

/** Every id a Batch 01–03 route can carry in its path or query, and those of the process modules (TASK-137). */
export interface IsolationTargets extends IsolationProcessTargets {
  projectId: string;
  taskId: string;
  predecessorTaskId: string;
  updateId: string;
  commentId: string;
  blockerId: string;
  checklistItemId: string;
  evidenceId: string;
  dependencyId: string;
  milestoneId: string;
  kpiId: string;
  handoverId: string;
  fileId: string;
  revisionId: string;
  notificationId: string;
  teamId: string;
  userId: string;
}

export const ISOLATION_IDS = Object.freeze({
  sharedPredecessorTask: "iso-task-shared-predecessor",
  designPredecessorTask: "iso-task-design-predecessor",
  sharedComment: "iso-comment-shared",
  designComment: "iso-comment-design",
  sharedAssignment: "iso-assignment-shared",
  designAssignment: "iso-assignment-design",
  sharedBlocker: "iso-blocker-shared",
  designBlocker: "iso-blocker-design",
  sharedChecklistItem: "iso-checklist-shared",
  designChecklistItem: "iso-checklist-design",
  sharedEvidence: "iso-evidence-shared",
  designEvidence: "iso-evidence-design",
  sharedDependency: "iso-dependency-shared",
  designDependency: "iso-dependency-design",
  sharedKpi: "iso-kpi-shared",
  designKpi: "iso-kpi-design",
  designHandover: "iso-handover-design",
  sharedBaseline: "iso-baseline-shared-v1",
  /** Dual Staff's `task_assigned` items, one per project; the Design one is the oldest (last page). */
  dualSharedNotification: "iso-notification-dual-shared",
  dualDeliveryNotification: "iso-notification-dual-delivery",
  dualDesignNotification: "iso-notification-dual-design",
  /** Left behind on projects their recipient does not see (a former team). */
  opsStaleNotification: "iso-notification-ops-stale",
  deliveryStaleNotification: "iso-notification-delivery-stale",
  dualCheckin: "iso-checkin-dual",
});

/** A WIB date with a seeded check-in (a Wednesday). */
export const ISOLATION_CHECKIN_DATE = "2026-11-25";

export interface IsolationFiles {
  shared: { fileId: string; revisionId: string };
  design: { fileId: string; revisionId: string };
}

export interface IsolationFixture extends CoordinationApiFixture {
  files: IsolationFiles;
  /** Records of the Shared project (Delivery + Design). */
  shared: IsolationTargets;
  /** Records of the Design Private project (Design only). */
  design: IsolationTargets;
}

/** Ids that name no row; every route must answer them as it answers a hidden row. */
export const ABSENT_TARGETS: IsolationTargets = Object.freeze({
  projectId: "iso-absent-project",
  taskId: "iso-absent-task",
  predecessorTaskId: "iso-absent-predecessor",
  updateId: "iso-absent-update",
  commentId: "iso-absent-comment",
  blockerId: "iso-absent-blocker",
  checklistItemId: "iso-absent-checklist",
  evidenceId: "iso-absent-evidence",
  dependencyId: "iso-absent-dependency",
  milestoneId: "iso-absent-milestone",
  kpiId: "iso-absent-kpi",
  handoverId: "iso-absent-handover",
  fileId: "iso-absent-file",
  revisionId: "iso-absent-revision",
  notificationId: "iso-absent-notification",
  teamId: "iso-absent-team",
  userId: "iso-absent-user",
  ...ISOLATION_ABSENT_PROCESS_TARGETS,
});

/** Rows this fixture adds, children before parents (D1 enforces foreign keys). */
const ISOLATION_ROWS_CHILD_FIRST = [
  "outbox_dispatch_receipt",
  "outbox_event",
  "audit_event",
  "mutation_receipt",
  "job_run",
  "invitation",
  "verification",
  "notification",
  "comment_assignment",
  "comment_mention",
  "comment",
  "task_dependency",
  "project_baseline_milestone",
  "project_baseline",
  "project_period_kpi",
  "project_health_override",
  "task_evidence",
  "task_checklist_item",
  "daily_checkin_task",
  "daily_checkin",
] as const;

async function uploadOwnerFile(owner: CoordinationApiMember, filename: string): Promise<{ fileId: string; revisionId: string }> {
  const response = await sendUpload({ cookie: owner.cookie, filename, body: syntheticPng() });
  if (response.status !== 201) {
    throw new Error(`owner upload of ${filename} failed with ${response.status}`);
  }
  const body = (await response.json()) as UploadedFileBody;
  return { fileId: body.file.id, revisionId: body.revision.id };
}

function targetsOf(files: IsolationFiles): { shared: IsolationTargets; design: IsolationTargets } {
  return {
    shared: {
      projectId: COORD_PROJECTS.shared,
      taskId: COORD_TASKS.shared,
      predecessorTaskId: ISOLATION_IDS.sharedPredecessorTask,
      updateId: COORD_UPDATES.sharedPosted,
      commentId: ISOLATION_IDS.sharedComment,
      blockerId: ISOLATION_IDS.sharedBlocker,
      checklistItemId: ISOLATION_IDS.sharedChecklistItem,
      evidenceId: ISOLATION_IDS.sharedEvidence,
      dependencyId: ISOLATION_IDS.sharedDependency,
      milestoneId: COORD_MILESTONES.shared,
      kpiId: ISOLATION_IDS.sharedKpi,
      handoverId: COORD_HANDOVERS.shared,
      fileId: files.shared.fileId,
      revisionId: files.shared.revisionId,
      notificationId: ISOLATION_IDS.dualSharedNotification,
      teamId: COORD_TEAMS.delivery,
      userId: COORD_USERS.dualStaff,
      ...ISOLATION_PROCESS_TARGETS.shared,
    },
    design: {
      projectId: COORD_PROJECTS.designPrivate,
      taskId: COORD_TASKS.designPrivate,
      predecessorTaskId: ISOLATION_IDS.designPredecessorTask,
      updateId: COORD_UPDATES.designPosted,
      commentId: ISOLATION_IDS.designComment,
      blockerId: ISOLATION_IDS.designBlocker,
      checklistItemId: ISOLATION_IDS.designChecklistItem,
      evidenceId: ISOLATION_IDS.designEvidence,
      dependencyId: ISOLATION_IDS.designDependency,
      milestoneId: COORD_MILESTONES.designPrivate,
      kpiId: ISOLATION_IDS.designKpi,
      handoverId: ISOLATION_IDS.designHandover,
      fileId: files.design.fileId,
      revisionId: files.design.revisionId,
      notificationId: ISOLATION_IDS.dualDesignNotification,
      teamId: COORD_TEAMS.design,
      userId: COORD_USERS.designStaff,
      ...ISOLATION_PROCESS_TARGETS.design,
    },
  };
}

let fixtureFiles: IsolationFiles | null = null;
let fixtureOwnerId = "";

/**
 * Resets every table, seeds the coordination fixture, uploads two owner
 * attachments, seeds the isolation records and signs in every persona.
 */
export async function setupIsolationFixture(): Promise<IsolationFixture> {
  await resetProcessTables();
  await env.DB.batch(ISOLATION_ROWS_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await deleteAllObjects();
  const coordination = await setupCoordinationApiFixture();
  fixtureOwnerId = coordination.owner.userId;
  fixtureFiles = {
    shared: await uploadOwnerFile(coordination.owner, "iso-shared-evidence.png"),
    design: await uploadOwnerFile(coordination.owner, "iso-design-evidence.png"),
  };
  await seedIsolationRecords();
  return { ...coordination, files: fixtureFiles, ...targetsOf(fixtureFiles) };
}

/**
 * Puts back the seeded state, so no test depends on another's order: clears
 * the isolation rows and every audit, receipt, outbox, job, invitation and
 * verification row; resets `version`, `last_mutation_id` (and the project's
 * `needs_owner`) on every project, team and member; lets
 * `resetCoordinationRows()` restore records, memberships, project teams,
 * lifecycles, statuses and roles; reseeds; and signs a persona in again when
 * a test deleted its sessions (an owner suspension or removal), updating its
 * `cookie` in place. Uploaded attachments stay.
 */
export async function resetIsolationRows(fixture?: IsolationFixture): Promise<void> {
  await resetProcessTables();
  await env.DB.batch([
    ...ISOLATION_ROWS_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare("UPDATE project SET version = 1, last_mutation_id = NULL, needs_owner = 0"),
    env.DB.prepare("UPDATE team SET version = 1, last_mutation_id = NULL"),
    env.DB.prepare("UPDATE member SET version = 1, last_mutation_id = NULL"),
  ]);
  await resetCoordinationRows();
  await seedIsolationRecords();
  if (fixture !== undefined) {
    await restoreIsolationSessions(fixture);
  }
}

/** The coordination fixture's synthetic member password (`coordination-fixture.ts`). */
const ISOLATION_MEMBER_PASSWORD = "synthetic-member-passphrase-1";

let isolationIpCounter = 0;
/** TEST-NET-1 addresses, apart from the other fixtures' sign-in buckets. */
export function nextIsolationIp(): string {
  isolationIpCounter += 1;
  return `192.0.2.${(isolationIpCounter % 250) + 1}`;
}

/** Signs `member` in again and returns the new session cookie (a fresh session row). */
export async function signInIsolationMember(member: CoordinationApiMember, ownerUserId: string): Promise<string> {
  const credentials =
    member.userId === ownerUserId
      ? { email: TEST_OWNER.email, password: TEST_OWNER.password }
      : { email: `${member.userId}@dotteam.test`, password: ISOLATION_MEMBER_PASSWORD };
  const response = await signIn(credentials, { ip: nextIsolationIp() });
  if (response.status !== 200) {
    throw new Error(`sign-in for ${member.userId} failed with ${response.status}`);
  }
  return cookieHeaderFrom(response);
}

const PERSONA_KEYS = [
  "owner",
  "deliveryDirector",
  "deliveryStaff",
  "designCto",
  "designStaff",
  "dualStaff",
  "opsStaff",
] as const;

/** Re-signs every persona whose sessions are gone, updating `fixture[key].cookie`. */
async function restoreIsolationSessions(fixture: IsolationFixture): Promise<void> {
  for (const key of PERSONA_KEYS) {
    const member = fixture[key];
    if ((await countIsolationRows("session", "user_id = ?", member.userId)) === 0) {
      member.cookie = await signInIsolationMember(member, fixture.owner.userId);
    }
  }
}

/** `COUNT(*)` of `table` (a fixed name from the caller) under `where`. */
export async function countIsolationRows(table: string, where = "1 = 1", ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS value FROM ${table} WHERE ${where}`)
    .bind(...params)
    .first<{ value: number }>();
  return row?.value ?? -1;
}

async function seedIsolationRecords(): Promise<void> {
  if (fixtureFiles === null) {
    throw new Error("setupIsolationFixture() has not run");
  }
  const owner = fixtureOwnerId;
  const files = fixtureFiles;
  const at = "2026-12-01T03:00:00Z";
  const statements: D1PreparedStatement[] = [
    // Strategic Shared project: a baseline revision needs the owner (DEC-020).
    env.DB.prepare("UPDATE project SET requires_owner_approval = 1, reporting_mode = 'finite' WHERE id = ?").bind(
      COORD_PROJECTS.shared,
    ),
    env.DB.prepare(
      "INSERT INTO project_baseline (id, project_id, baseline_version, reason, created_by_user_id) VALUES (?, ?, 1, NULL, ?)",
    ).bind(ISOLATION_IDS.sharedBaseline, COORD_PROJECTS.shared, owner),
    env.DB.prepare(
      "INSERT INTO project_baseline_milestone (project_baseline_id, milestone_id, weight) VALUES (?, ?, 1)",
    ).bind(ISOLATION_IDS.sharedBaseline, COORD_MILESTONES.shared),
    // The Shared handover's offer event, so the seeded week counts one offer.
    env.DB.prepare(
      "INSERT INTO handover_event (id, handover_id, kind, actor_user_id, reason, created_at) VALUES (?, ?, 'offered', ?, NULL, ?)",
    ).bind("iso-handover-event-offered", COORD_HANDOVERS.shared, COORD_USERS.deliveryDirector, at),
    // Design Private handover: Design sends to Ops, so no Delivery team is on it.
    env.DB.prepare(
      `INSERT INTO handover (id, project_id, title, title_normalized, sending_team_id, receiving_team_id, custody_team_id,
         status, created_by_user_id, created_at, updated_at)
       VALUES (?, ?, 'Secret design handover', 'secret design handover', ?, ?, ?, 'draft', ?, ?, ?)`,
    ).bind(
      ISOLATION_IDS.designHandover,
      COORD_PROJECTS.designPrivate,
      COORD_TEAMS.design,
      COORD_TEAMS.ops,
      COORD_TEAMS.design,
      COORD_USERS.designCto,
      at,
      at,
    ),
  ];
  const perProject = [
    {
      projectId: COORD_PROJECTS.shared,
      taskId: COORD_TASKS.shared,
      predecessorTaskId: ISOLATION_IDS.sharedPredecessorTask,
      commentId: ISOLATION_IDS.sharedComment,
      commentAuthor: COORD_USERS.deliveryDirector,
      assignmentId: ISOLATION_IDS.sharedAssignment,
      assignee: COORD_USERS.designStaff,
      assigner: COORD_USERS.deliveryStaff,
      blockerId: ISOLATION_IDS.sharedBlocker,
      checklistItemId: ISOLATION_IDS.sharedChecklistItem,
      evidenceId: ISOLATION_IDS.sharedEvidence,
      revisionId: files.shared.revisionId,
      dependencyId: ISOLATION_IDS.sharedDependency,
      kpiId: ISOLATION_IDS.sharedKpi,
    },
    {
      projectId: COORD_PROJECTS.designPrivate,
      taskId: COORD_TASKS.designPrivate,
      predecessorTaskId: ISOLATION_IDS.designPredecessorTask,
      commentId: ISOLATION_IDS.designComment,
      commentAuthor: COORD_USERS.designCto,
      assignmentId: ISOLATION_IDS.designAssignment,
      assignee: COORD_USERS.dualStaff,
      assigner: COORD_USERS.designCto,
      blockerId: ISOLATION_IDS.designBlocker,
      checklistItemId: ISOLATION_IDS.designChecklistItem,
      evidenceId: ISOLATION_IDS.designEvidence,
      revisionId: files.design.revisionId,
      dependencyId: ISOLATION_IDS.designDependency,
      kpiId: ISOLATION_IDS.designKpi,
    },
  ];
  for (const seed of perProject) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, created_by_user_id, created_at, updated_at)
         VALUES (?, ?, 'Isolation predecessor', 'isolation predecessor', 'ready', ?, ?, ?)`,
      ).bind(seed.predecessorTaskId, seed.projectId, owner, at, at),
      env.DB.prepare(
        "INSERT INTO task_dependency (id, project_id, predecessor_task_id, successor_task_id, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
      ).bind(seed.dependencyId, seed.projectId, seed.predecessorTaskId, seed.taskId, owner),
      env.DB.prepare("INSERT INTO comment (id, project_id, task_id, author_user_id, body) VALUES (?, ?, ?, ?, 'Isolation comment')").bind(
        seed.commentId,
        seed.projectId,
        seed.taskId,
        seed.commentAuthor,
      ),
      env.DB.prepare(
        "INSERT INTO comment_assignment (id, comment_id, project_id, assignee_user_id, assigned_by_user_id) VALUES (?, ?, ?, ?, ?)",
      ).bind(seed.assignmentId, seed.commentId, seed.projectId, seed.assignee, seed.assigner),
      env.DB.prepare(
        `INSERT INTO blocker (id, task_id, project_id, raised_by_user_id, owner_user_id, impact, next_action, follow_up_date)
         VALUES (?, ?, ?, ?, ?, 'Isolation impact', 'Isolation next action', '2099-06-20')`,
      ).bind(seed.blockerId, seed.taskId, seed.projectId, owner, COORD_USERS.dualStaff),
      env.DB.prepare("INSERT INTO task_checklist_item (id, task_id, label, position) VALUES (?, ?, 'Isolation step', 1)").bind(
        seed.checklistItemId,
        seed.taskId,
      ),
      env.DB.prepare(
        "INSERT INTO task_evidence (id, task_id, kind, file_revision_id, added_by_user_id) VALUES (?, ?, 'file_revision', ?, ?)",
      ).bind(seed.evidenceId, seed.taskId, seed.revisionId, owner),
      env.DB.prepare(
        `INSERT INTO project_period_kpi (id, project_id, name, period_start, period_end, target_value, created_by_user_id)
         VALUES (?, ?, 'Isolation KPI', '2099-06-01', '2099-06-30', 10, ?)`,
      ).bind(seed.kpiId, seed.projectId, owner),
    );
  }
  const notifications: [string, string, string, string, string][] = [
    [ISOLATION_IDS.dualSharedNotification, COORD_USERS.dualStaff, COORD_PROJECTS.shared, COORD_TASKS.shared, "2026-12-01T04:00:00Z"],
    [ISOLATION_IDS.dualDeliveryNotification, COORD_USERS.dualStaff, COORD_PROJECTS.delivery, COORD_TASKS.delivery, "2026-12-01T05:00:00Z"],
    [ISOLATION_IDS.dualDesignNotification, COORD_USERS.dualStaff, COORD_PROJECTS.designPrivate, COORD_TASKS.designPrivate, "2026-12-01T03:30:00Z"],
    [ISOLATION_IDS.opsStaleNotification, COORD_USERS.opsStaff, COORD_PROJECTS.shared, COORD_TASKS.shared, "2026-12-01T04:00:00Z"],
    [ISOLATION_IDS.deliveryStaleNotification, COORD_USERS.deliveryStaff, COORD_PROJECTS.designPrivate, COORD_TASKS.designPrivate, "2026-12-01T04:00:00Z"],
  ];
  for (const [id, recipient, projectId, taskId, createdAt] of notifications) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, task_id, actor_user_id, source_version, dedup_key, created_at)
         VALUES (?, ?, 'task_assigned', 1, ?, ?, ?, 1, ?, ?)`,
      ).bind(id, recipient, projectId, taskId, owner, `iso:${id}`, createdAt),
    );
  }
  statements.push(
    env.DB.prepare("INSERT INTO daily_checkin (id, user_id, wib_date, note) VALUES (?, ?, ?, 'Isolation check-in')").bind(
      ISOLATION_IDS.dualCheckin,
      COORD_USERS.dualStaff,
      ISOLATION_CHECKIN_DATE,
    ),
    env.DB.prepare(
      "INSERT INTO daily_checkin_task (daily_checkin_id, task_id, to_status) VALUES (?, ?, 'in_progress'), (?, ?, 'in_progress')",
    ).bind(ISOLATION_IDS.dualCheckin, COORD_TASKS.shared, ISOLATION_IDS.dualCheckin, COORD_TASKS.designPrivate),
  );
  await env.DB.batch(statements);
  await env.DB.batch(isolationProcessStatements(owner));
}

export type IsolationMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Calls the Worker as `member`. Writes carry the same-origin `Origin`, a JSON
 * body and a fresh `Idempotency-Key`, so a refusal is never an origin or key
 * error.
 */
export function isolationApi(
  member: CoordinationApiMember,
  method: IsolationMethod,
  path: string,
  body?: unknown,
): Promise<Response> {
  const headers = new Headers({ Cookie: member.cookie });
  if (method !== "GET") {
    headers.set("Origin", AUTH_ORIGIN);
    headers.set("Content-Type", "application/json");
    headers.set("Idempotency-Key", `iso-${crypto.randomUUID()}`);
  }
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
    method,
    headers,
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
}

/** GETs `path` as `member`, expects 200 and returns the JSON body. */
export async function isolationRead<Body = Record<string, unknown>>(member: CoordinationApiMember, path: string): Promise<Body> {
  const response = await isolationApi(member, "GET", path);
  expect(response.status, `GET ${path}`).toBe(200);
  return (await response.json()) as Body;
}

/** Row counts of every table a refused write or a skipped job must leave unchanged. */
export const ISOLATION_EFFECT_TABLES = [
  "audit_event",
  "mutation_receipt",
  "outbox_event",
  "notification",
  "task_activity",
  "comment",
  "comment_assignment",
  "handover_event",
  "project_baseline",
  "project_lifecycle_event",
  "project_health_override",
  "project_team",
  "team_membership",
  "task_dependency",
  "task_checklist_item",
  "task_evidence",
  "blocker",
  "file_revision",
  "upload_reservation",
  "client_journey",
  "client_publication",
  "client_publication_asset",
  "client_publication_withdrawal",
  "client_asset_withdrawal",
  "client_external_approval",
  "share_link",
  ...PROCESS_TABLES_CHILD_FIRST.filter((table) => table !== "notification"),
] as const;

export async function isolationEffectCounts(): Promise<Record<string, number>> {
  const results = await env.DB.batch<{ value: number }>(
    ISOLATION_EFFECT_TABLES.map((table) => env.DB.prepare(`SELECT COUNT(*) AS value FROM ${table}`)),
  );
  return Object.fromEntries(ISOLATION_EFFECT_TABLES.map((table, index) => [table, results[index]?.results[0]?.value ?? -1]));
}

/** Sum of the guarded `version` columns a refused write must not bump. */
export async function isolationVersionSum(): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COALESCE(SUM(version), 0) FROM project) + (SELECT COALESCE(SUM(version), 0) FROM task)
          + (SELECT COALESCE(SUM(version), 0) FROM team) + (SELECT COALESCE(SUM(version), 0) FROM member)
          + (SELECT COALESCE(SUM(version), 0) FROM milestone) + (SELECT COALESCE(SUM(version), 0) FROM handover)
          + (SELECT COALESCE(SUM(version), 0) FROM blocker) + (SELECT COALESCE(SUM(version), 0) FROM comment_assignment)
          + (SELECT COALESCE(SUM(version), 0) FROM project_period_kpi) + (SELECT COALESCE(SUM(version), 0) FROM project_update)
          + (SELECT COALESCE(SUM(version), 0) FROM task_checklist_item) + (SELECT COALESCE(SUM(version), 0) FROM task_evidence)
          + ${["workspace_module", "document", "workflow", "workflow_run", "workflow_run_step", "workflow_step_evidence", "client", "client_contact", "intake_item", "scope_change", "saved_view"]
            .map((table) => `(SELECT COALESCE(SUM(version), 0) FROM ${table})`)
            .join(" + ")}
          + (SELECT COUNT(*) FROM file_object WHERE deleted_at IS NOT NULL) AS value`,
  ).first<{ value: number }>();
  return row?.value ?? -1;
}

/** The current `version` of one row (`table` is a fixed name from the caller). */
export async function isolationVersionOf(table: "project" | "team" | "member" | "handover" | "comment_assignment", id: string): Promise<number> {
  const column = table === "member" ? "user_id" : "id";
  const row = await env.DB.prepare(`SELECT version FROM ${table} WHERE ${column} = ?`).bind(id).first<{ version: number }>();
  if (row === null) {
    throw new Error(`${table} ${id} missing`);
  }
  return row.version;
}

export async function setIsolationMemberStatus(userId: string, status: "active" | "suspended" | "removed"): Promise<void> {
  await env.DB.prepare("UPDATE member SET status = ? WHERE user_id = ?").bind(status, userId).run();
}
