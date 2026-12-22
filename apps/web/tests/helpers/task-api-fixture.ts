import { normalizeName } from "@dotteam/shared/contracts/common";
import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { AUTH_ORIGIN } from "./auth-fixtures";
import { resetCoordinationTables } from "./db-coordination-reset";
import { resetExecutionTables } from "./db-execution-reset";
import {
  PROJECT_TEAMS,
  PROJECT_USERS,
  insertProjects,
  memberName,
  setupProjectApiFixture,
  type ProjectApiFixture,
  type ProjectApiMember,
} from "./project-fixture";

// Synthetic TASK-060 task API fixture (public repository: `dotteam.test`
// only), on top of the TASK-039 project fixture (teams X Delivery, Y
// Engineering, Z Ops, W Design; `owner`, `directorX` in X and W, `ctoY` in Y,
// `staffX` in X, `staffZ` in Z, a suspended Director in X). Adds `staffX2`,
// an active Staff member in X who never signs in, and three projects:
// - `x`: active, team X, owner `directorX`;
// - `y`: active, team Y, owner `ctoY` (hidden from X and Z members);
// - `closed`: completed, team X, owner `directorX`.
// `resetTaskRows()` clears tasks, their children, files and the mutation
// ledger between tests; members, teams, projects and sessions stay.

export const TASK_PROJECTS = Object.freeze({
  x: "task-project-x",
  y: "task-project-y",
  closed: "task-project-closed",
});

export const TASK_USERS = Object.freeze({
  ...PROJECT_USERS,
  staffX2: "task-user-staff-x2",
});

export interface TaskApiFixture extends ProjectApiFixture {
  staffX2UserId: string;
}

/** Resets identity, domain and execution tables, seeds members, teams and projects. */
export async function setupTaskApiFixture(): Promise<TaskApiFixture> {
  await resetTaskRows();
  const fixture = await setupProjectApiFixture();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
      TASK_USERS.staffX2,
      memberName(TASK_USERS.staffX2),
      `${TASK_USERS.staffX2}@dotteam.test`,
    ),
    env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, 'staff', 'active')").bind(
      `member-${TASK_USERS.staffX2}`,
      TASK_USERS.staffX2,
    ),
    env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(
      PROJECT_TEAMS.x,
      TASK_USERS.staffX2,
    ),
  ]);
  await insertProjects(
    [
      {
        id: TASK_PROJECTS.x,
        name: "Synthetic Task Project X",
        ownerUserId: PROJECT_USERS.directorX,
        teamIds: [PROJECT_TEAMS.x],
        updatedAt: "2026-12-20T08:00:00Z",
        lifecycle: "active",
      },
      {
        id: TASK_PROJECTS.y,
        name: "Synthetic Task Project Y",
        ownerUserId: PROJECT_USERS.ctoY,
        teamIds: [PROJECT_TEAMS.y],
        updatedAt: "2026-12-20T08:00:00Z",
        lifecycle: "active",
      },
      {
        id: TASK_PROJECTS.closed,
        name: "Synthetic Task Project Closed",
        ownerUserId: PROJECT_USERS.directorX,
        teamIds: [PROJECT_TEAMS.x],
        updatedAt: "2026-12-20T08:00:00Z",
        lifecycle: "completed",
      },
    ],
    fixture.owner.userId,
  );
  return { ...fixture, staffX2UserId: TASK_USERS.staffX2 };
}

/**
 * Clears tasks, their children, synthetic files and the mutation ledger;
 * coordination rows that point at tasks (dependencies, milestone links,
 * TASK-083) go first.
 */
export async function resetTaskRows(): Promise<void> {
  await resetCoordinationTables();
  await resetExecutionTables();
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation", "audit_event", "mutation_receipt", "outbox_event"].map(
      (table) => env.DB.prepare(`DELETE FROM ${table}`),
    ),
  );
}

export interface TaskRequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT";
  /** Serialized as JSON unless already a string. */
  body?: unknown;
  idempotencyKey?: string;
}

/** Calls the Worker on the serving origin as `member` (same-origin `Origin` on writes). */
export function taskApi(member: ProjectApiMember, path: string, options: TaskRequestOptions = {}): Promise<Response> {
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
      options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body),
  });
}

export interface SeededTask {
  id: string;
  projectId: string;
  title?: string;
  status?: "backlog" | "ready" | "in_progress" | "in_review" | "done" | "canceled";
  priority?: number;
  assigneeUserId?: string | null;
  reviewerUserId?: string | null;
  createdByUserId: string;
  startDate?: string | null;
  dueDate?: string | null;
  version?: number;
}

/** Inserts tasks directly (read, paging and command fixtures), in one batch. */
export async function insertTasks(tasks: readonly SeededTask[]): Promise<void> {
  await env.DB.batch(
    tasks.map((seeded) => {
      const title = seeded.title ?? `Synthetic task ${seeded.id}`;
      return env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, priority, assignee_user_id,
           reviewer_user_id, created_by_user_id, start_date, due_date, version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        seeded.id,
        seeded.projectId,
        title,
        normalizeName(title),
        seeded.status ?? "backlog",
        seeded.priority ?? 2,
        seeded.assigneeUserId ?? null,
        seeded.reviewerUserId ?? null,
        seeded.createdByUserId,
        seeded.startDate ?? null,
        seeded.dueDate ?? null,
        seeded.version ?? 1,
      );
    }),
  );
}

export interface TaskLedgerCounts {
  tasks: number;
  activities: number;
  notifications: number;
  auditEvents: number;
  mutationReceipts: number;
  outboxEvents: number;
}

export async function countTaskLedger(): Promise<TaskLedgerCounts> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM task) AS tasks,
            (SELECT COUNT(*) FROM task_activity) AS activities,
            (SELECT COUNT(*) FROM notification) AS notifications,
            (SELECT COUNT(*) FROM audit_event) AS auditEvents,
            (SELECT COUNT(*) FROM mutation_receipt) AS mutationReceipts,
            (SELECT COUNT(*) FROM outbox_event) AS outboxEvents`,
  ).first<TaskLedgerCounts>();
  if (row === null) {
    throw new Error("task ledger count returned no row");
  }
  return row;
}

export interface TaskChildRow {
  table: "task_activity" | "notification";
  task_id: string;
  project_id: string;
  actor_user_id: string;
  kind: string;
  recipient_user_id: string | null;
}

/** Every activity and notification row, for the child `project_id` equality assertions. */
export async function readTaskChildren(): Promise<TaskChildRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT 'task_activity' AS "table", task_id, project_id, actor_user_id, kind, NULL AS recipient_user_id
       FROM task_activity
     UNION ALL
     SELECT 'notification', task_id, project_id, actor_user_id, kind, recipient_user_id FROM notification
     ORDER BY 1, 5, 6`,
  ).all<TaskChildRow>();
  return results;
}

/** Asserts every activity and notification row of `taskId` carries the task's own project. */
export async function expectChildrenInTaskProject(taskId: string): Promise<TaskChildRow[]> {
  const project = await env.DB.prepare("SELECT project_id FROM task WHERE id = ?")
    .bind(taskId)
    .first<{ project_id: string }>();
  const children = (await readTaskChildren()).filter((row) => row.task_id === taskId);
  expect(children.length).toBeGreaterThan(0);
  for (const child of children) {
    expect(child.project_id).toBe(project?.project_id);
  }
  return children;
}

/** The error envelope without its per-request id, to compare two 404s byte for byte. */
export async function envelopeWithoutRequestId(response: Response): Promise<unknown> {
  const body = (await response.json()) as Record<string, unknown>;
  expect(typeof body.requestId).toBe("string");
  delete body.requestId;
  return { status: response.status, body };
}
