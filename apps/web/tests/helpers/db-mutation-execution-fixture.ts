import { env } from "cloudflare:workers";
import type { MemberRole, MemberStatus } from "../../src/db/schema";
import { resetDomainTables } from "./db-domain-reset";
import { resetExecutionTables } from "./db-execution-reset";

// Synthetic TASK-057 daily-execution fixture for the guarded-mutation tests.
// Team X: Director D, Staff S (assignee), Staff R (reviewer), Staff M (an
// unassigned teammate), suspended Staff; team Y: CTO Y;
// team Z: Staff C; `owner` in no team. Project P (active) and PC (completed)
// on team X, owned by `owner`; project Q on team Y, owned by CTO Y. Task T in
// P is `in_progress`, assigned to S with reviewer R; task TQ in Q is
// `in_progress`, assigned to CTO Y.

export const EXEC_USERS = Object.freeze({
  owner: "exec-user-owner",
  director: "exec-user-director",
  staff: "exec-user-staff",
  reviewer: "exec-user-reviewer",
  teammate: "exec-user-teammate",
  cto: "exec-user-cto",
  outsider: "exec-user-outsider",
  suspended: "exec-user-suspended",
});

export const EXEC_TEAMS = Object.freeze({ x: "exec-team-x", y: "exec-team-y", z: "exec-team-z" });

export const EXEC_PROJECTS = Object.freeze({
  p: "exec-project-p",
  completed: "exec-project-completed",
  q: "exec-project-q",
});

export const EXEC_TASKS = Object.freeze({ t: "exec-task-t", q: "exec-task-q" });

/** A UTC instant in the DEC-029 form, for `*_at` columns the caller sets. */
export const EXEC_NOW = "2026-12-21T09:30:00Z";

const MEMBERS: readonly { userId: string; role: MemberRole; status: MemberStatus; teamIds: string[] }[] = [
  { userId: EXEC_USERS.owner, role: "owner", status: "active", teamIds: [] },
  { userId: EXEC_USERS.director, role: "director", status: "active", teamIds: [EXEC_TEAMS.x] },
  { userId: EXEC_USERS.staff, role: "staff", status: "active", teamIds: [EXEC_TEAMS.x] },
  { userId: EXEC_USERS.reviewer, role: "staff", status: "active", teamIds: [EXEC_TEAMS.x] },
  { userId: EXEC_USERS.teammate, role: "staff", status: "active", teamIds: [EXEC_TEAMS.x] },
  { userId: EXEC_USERS.cto, role: "cto", status: "active", teamIds: [EXEC_TEAMS.y] },
  { userId: EXEC_USERS.outsider, role: "staff", status: "active", teamIds: [EXEC_TEAMS.z] },
  { userId: EXEC_USERS.suspended, role: "staff", status: "suspended", teamIds: [EXEC_TEAMS.x] },
];

const PROJECTS: readonly { id: string; ownerUserId: string; lifecycle: string; teamId: string }[] = [
  { id: EXEC_PROJECTS.p, ownerUserId: EXEC_USERS.owner, lifecycle: "active", teamId: EXEC_TEAMS.x },
  { id: EXEC_PROJECTS.completed, ownerUserId: EXEC_USERS.owner, lifecycle: "completed", teamId: EXEC_TEAMS.x },
  { id: EXEC_PROJECTS.q, ownerUserId: EXEC_USERS.cto, lifecycle: "active", teamId: EXEC_TEAMS.y },
];

/** Clears execution, file, domain and identity rows (children first). */
export async function resetExecutionFixture(): Promise<void> {
  await resetExecutionTables();
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) =>
      env.DB.prepare(`DELETE FROM ${table}`),
    ),
  );
  await resetDomainTables();
}

/** Resets, then inserts the whole fixture. */
export async function seedExecutionFixture(): Promise<void> {
  await resetExecutionFixture();
  const statements: D1PreparedStatement[] = [];
  for (const [name, teamId] of Object.entries(EXEC_TEAMS)) {
    statements.push(
      env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(
        teamId,
        `Team ${name}`,
        `team ${name}`,
      ),
    );
  }
  for (const { userId, role, status, teamIds } of MEMBERS) {
    statements.push(
      env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").bind(
        userId,
        `Synthetic ${userId}`,
        `${userId}@dotteam.test`,
      ),
      env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, ?)").bind(
        `member-${userId}`,
        userId,
        role,
        status,
      ),
      ...teamIds.map((teamId) =>
        env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
      ),
    );
  }
  for (const { id, ownerUserId, lifecycle, teamId } of PROJECTS) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, lifecycle) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(id, `Synthetic ${id}`, `synthetic ${id}`, ownerUserId, ownerUserId, lifecycle),
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(id, teamId),
    );
  }
  await env.DB.batch(statements);
  await insertTask(EXEC_TASKS.t, EXEC_PROJECTS.p, {
    status: "in_progress",
    assigneeUserId: EXEC_USERS.staff,
    reviewerUserId: EXEC_USERS.reviewer,
  });
  await insertTask(EXEC_TASKS.q, EXEC_PROJECTS.q, { status: "in_progress", assigneeUserId: EXEC_USERS.cto });
}

export async function insertTask(
  id: string,
  projectId: string,
  fields: { status?: string; assigneeUserId?: string | null; reviewerUserId?: string | null } = {},
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO task (id, project_id, title, title_normalized, status, assignee_user_id, reviewer_user_id, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      projectId,
      `Synthetic ${id}`,
      `synthetic ${id}`,
      fields.status ?? "backlog",
      fields.assigneeUserId ?? null,
      fields.reviewerUserId ?? null,
      EXEC_USERS.director,
    )
    .run();
}

/** Sets a column directly, as a concurrent writer outside this command would (no version bump). */
export async function setRowColumn(
  table: "task" | "project" | "member" | "blocker",
  id: string,
  column: "status" | "lifecycle",
  value: string,
): Promise<void> {
  const key = table === "member" ? "user_id" : "id";
  await env.DB.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`).bind(value, id).run();
}

export async function removeTeamMember(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?")
    .bind(teamId, userId)
    .run();
}

export async function insertUrlEvidence(
  taskId: string,
  id: string,
  options: { url?: string; withdrawn?: boolean } = {},
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO task_evidence (id, task_id, kind, url, added_by_user_id, withdrawn_at, withdrawn_by_user_id)
     VALUES (?, ?, 'external_url', ?, ?, ?, ?)`,
  )
    .bind(
      id,
      taskId,
      options.url ?? "https://example.test/pull/1",
      EXEC_USERS.staff,
      options.withdrawn ? EXEC_NOW : null,
      options.withdrawn ? EXEC_USERS.staff : null,
    )
    .run();
}

/** Inserts one attached file revision (`<id>-file`) and file evidence `id` pinned to it. */
export async function insertFileEvidence(
  taskId: string,
  id: string,
  options: { withdrawn?: boolean; tombstoned?: boolean } = {},
): Promise<void> {
  const fileObjectId = `${id}-file`;
  const revisionId = `${id}-revision`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO upload_reservation
         (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id)
       VALUES (?, 'create', ?, ?, 'evidence.pdf', 1024, 'attached', ?)`,
    ).bind(revisionId, fileObjectId, `files/${fileObjectId}/${revisionId}`, EXEC_USERS.staff),
    env.DB.prepare(
      "INSERT INTO file_object (id, created_by_user_id, deleted_at, deleted_by_user_id) VALUES (?, ?, ?, ?)",
    ).bind(
      fileObjectId,
      EXEC_USERS.staff,
      options.tombstoned ? EXEC_NOW : null,
      options.tombstoned ? EXEC_USERS.staff : null,
    ),
    env.DB.prepare(
      `INSERT INTO file_revision
         (id, file_object_id, revision_number, object_key, original_filename, content_type, byte_size, sha256, created_by_user_id)
       VALUES (?, ?, 1, ?, 'evidence.pdf', 'application/pdf', 1024, ?, ?)`,
    ).bind(revisionId, fileObjectId, `files/${fileObjectId}/${revisionId}`, "c".repeat(64), EXEC_USERS.staff),
    env.DB.prepare(
      `INSERT INTO task_evidence (id, task_id, kind, file_revision_id, added_by_user_id, withdrawn_at, withdrawn_by_user_id)
       VALUES (?, ?, 'file_revision', ?, ?, ?, ?)`,
    ).bind(
      id,
      taskId,
      revisionId,
      EXEC_USERS.staff,
      options.withdrawn ? EXEC_NOW : null,
      options.withdrawn ? EXEC_USERS.staff : null,
    ),
  ]);
}

/** Withdraws evidence directly, as a concurrent withdrawal would. */
export async function withdrawEvidence(id: string): Promise<void> {
  await env.DB.prepare(
    "UPDATE task_evidence SET withdrawn_at = ?, withdrawn_by_user_id = ?, version = version + 1 WHERE id = ?",
  )
    .bind(EXEC_NOW, EXEC_USERS.staff, id)
    .run();
}

export async function tombstoneFile(fileObjectId: string): Promise<void> {
  await env.DB.prepare("UPDATE file_object SET deleted_at = ?, deleted_by_user_id = ? WHERE id = ?")
    .bind(EXEC_NOW, EXEC_USERS.staff, fileObjectId)
    .run();
}

export async function insertChecklistItem(
  taskId: string,
  id: string,
  options: { required?: boolean; completed?: boolean } = {},
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO task_checklist_item (id, task_id, label, required, position, completed_at, completed_by_user_id)
     VALUES (?, ?, ?, ?, 0, ?, ?)`,
  )
    .bind(
      id,
      taskId,
      `Criterion ${id}`,
      options.required ? 1 : 0,
      options.completed ? EXEC_NOW : null,
      options.completed ? EXEC_USERS.staff : null,
    )
    .run();
}

export async function insertBlocker(
  taskId: string,
  id: string,
  options: { required?: boolean; critical?: boolean; status?: "open" | "mitigating" | "resolved" } = {},
): Promise<void> {
  const status = options.status ?? "open";
  const resolved = status === "resolved";
  await env.DB.prepare(
    `INSERT INTO blocker
       (id, task_id, project_id, raised_by_user_id, owner_user_id, impact, next_action, follow_up_date,
        required, critical, status, resolution_reason, resolved_by_user_id, resolved_at)
     SELECT ?, "id", "project_id", ?, ?, 'Synthetic impact', 'Synthetic next action', '2026-12-31', ?, ?, ?, ?, ?, ?
     FROM task WHERE id = ?`,
  )
    .bind(
      id,
      EXEC_USERS.staff,
      EXEC_USERS.staff,
      options.required || options.critical ? 1 : 0,
      options.critical ? 1 : 0,
      status,
      resolved ? "Synthetic resolution" : null,
      resolved ? EXEC_USERS.staff : null,
      resolved ? EXEC_NOW : null,
      taskId,
    )
    .run();
}

export async function insertProjectUpdate(id: string, projectId: string, authorUserId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO project_update (id, project_id, author_user_id, period_start, period_end, summary)
     VALUES (?, ?, ?, '2026-12-14', '2026-12-20', 'Synthetic summary')`,
  )
    .bind(id, projectId, authorUserId)
    .run();
}

export const EXECUTION_COUNTED_TABLES = [
  "task",
  "task_activity",
  "notification",
  "task_checklist_item",
  "task_evidence",
  "blocker",
  "comment",
  "comment_mention",
  "project_update",
  "project_update_revision",
  "project_update_task",
  "daily_checkin",
  "daily_checkin_task",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
] as const;
export type ExecutionCountedTable = (typeof EXECUTION_COUNTED_TABLES)[number];

/** Row counts of every execution and ledger table, read in one batch. */
export async function countExecutionRows(): Promise<Record<ExecutionCountedTable, number>> {
  const results = await env.DB.batch(
    EXECUTION_COUNTED_TABLES.map((table) => env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table}`)),
  );
  return Object.fromEntries(
    EXECUTION_COUNTED_TABLES.map((table, index) => [
      table,
      (results[index]?.results[0] as { total: number } | undefined)?.total ?? 0,
    ]),
  ) as Record<ExecutionCountedTable, number>;
}

export interface StoredTaskRow {
  status: string;
  version: number;
  assignee_user_id: string | null;
  reviewer_user_id: string | null;
  last_mutation_id: string | null;
}

export async function readTaskRow(id: string): Promise<StoredTaskRow | null> {
  return env.DB.prepare(
    "SELECT status, version, assignee_user_id, reviewer_user_id, last_mutation_id FROM task WHERE id = ?",
  )
    .bind(id)
    .first<StoredTaskRow>();
}

export async function selectRows<T>(sql: string, ...params: unknown[]): Promise<T[]> {
  const { results } = await env.DB.prepare(sql)
    .bind(...params)
    .all<T>();
  return results;
}
