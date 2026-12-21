import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { AUTH_ORIGIN } from "./auth-fixtures";
import type { ProjectApiMember } from "./project-fixture";

// Synthetic TASK-063 task-flow helpers (public repository: `dotteam.test`
// only), on top of the TASK-060 task API fixture (`setupTaskApiFixture`:
// projects `x` (team X, owner `directorX`), `y` (team Y, owner `ctoY`) and
// the completed `closed`; `staffX` and the never-signed-in `staffX2` in X).
// Rows are written with direct SQL so each test starts from a known state;
// the commands under test write only through the API.

export interface FlowRequestOptions {
  method?: "POST" | "PATCH" | "DELETE";
  /** Serialized as JSON unless already a string. */
  body?: unknown;
  /** `null` sends no Idempotency-Key header. */
  idempotencyKey?: string | null;
}

let keyCounter = 0;

/** A fresh Idempotency-Key per call unless the test names one. */
export function nextFlowKey(): string {
  keyCounter += 1;
  return `task-flow-key-${keyCounter}`;
}

/** Calls a task-flow route as `member` (same-origin `Origin`, JSON body). */
export function flowApi(member: ProjectApiMember, path: string, options: FlowRequestOptions = {}): Promise<Response> {
  const headers = new Headers({ Cookie: member.cookie, Origin: AUTH_ORIGIN, "Content-Type": "application/json" });
  const idempotencyKey = options.idempotencyKey === undefined ? nextFlowKey() : options.idempotencyKey;
  if (idempotencyKey !== null) {
    headers.set("Idempotency-Key", idempotencyKey);
  }
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
    method: options.method ?? "POST",
    headers,
    body:
      options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body),
  });
}

/** `POST /api/v1/tasks/:taskId/transitions`. */
export function transitionAs(
  member: ProjectApiMember,
  taskId: string,
  body: unknown,
  idempotencyKey?: string,
): Promise<Response> {
  return flowApi(member, `/api/v1/tasks/${taskId}/transitions`, { body, idempotencyKey });
}

export interface FlowTaskRow {
  status: string;
  version: number;
  assignee_user_id: string | null;
  reviewer_user_id: string | null;
  status_changed_at: string;
}

export async function readFlowTask(taskId: string): Promise<FlowTaskRow | null> {
  return env.DB.prepare(
    "SELECT status, version, assignee_user_id, reviewer_user_id, status_changed_at FROM task WHERE id = ?",
  )
    .bind(taskId)
    .first<FlowTaskRow>();
}

/** Inserts an external URL evidence row (optionally withdrawn) and returns its id. */
export async function insertUrlEvidence(
  taskId: string,
  addedByUserId: string,
  options: { url?: string; withdrawn?: boolean } = {},
): Promise<string> {
  const evidenceId = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO task_evidence (id, task_id, kind, url, added_by_user_id, withdrawn_at, withdrawn_by_user_id)
     VALUES (?, ?, 'external_url', ?, ?,
             CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now') END, CASE WHEN ? THEN ? END)`,
  )
    .bind(
      evidenceId,
      taskId,
      options.url ?? "https://example.test/pull/1",
      addedByUserId,
      options.withdrawn === true ? 1 : 0,
      options.withdrawn === true ? 1 : 0,
      addedByUserId,
    )
    .run();
  return evidenceId;
}

export interface SeededChecklistItem {
  id: string;
  taskId: string;
  label?: string;
  required?: boolean;
  position?: number;
  /** Completed by this user now. */
  completedByUserId?: string;
}

export async function insertChecklistItems(items: readonly SeededChecklistItem[]): Promise<void> {
  await env.DB.batch(
    items.map((item, index) =>
      env.DB.prepare(
        `INSERT INTO task_checklist_item (id, task_id, label, required, position, completed_at, completed_by_user_id)
         VALUES (?, ?, ?, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%SZ', 'now') END, ?)`,
      ).bind(
        item.id,
        item.taskId,
        item.label ?? `Synthetic criterion ${item.id}`,
        item.required === true ? 1 : 0,
        item.position ?? index,
        item.completedByUserId ?? null,
        item.completedByUserId ?? null,
      ),
    ),
  );
}

/** Inserts an open blocker on a task (project from the task) and returns its id. */
export async function insertOpenBlocker(
  taskId: string,
  userId: string,
  options: { required: boolean; critical?: boolean; status?: "open" | "mitigating" | "resolved" },
): Promise<string> {
  const blockerId = crypto.randomUUID();
  const resolved = options.status === "resolved";
  await env.DB.prepare(
    `INSERT INTO blocker (id, task_id, project_id, raised_by_user_id, owner_user_id, impact, next_action,
       follow_up_date, required, critical, status, resolution_reason, resolved_by_user_id, resolved_at)
     SELECT ?, id, project_id, ?, ?, 'Synthetic impact', 'Synthetic next action', '2099-01-01', ?, ?, ?,
       CASE WHEN ? THEN 'Synthetic fix' END, CASE WHEN ? THEN ? END,
       CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now') END
     FROM task WHERE id = ?`,
  )
    .bind(
      blockerId,
      userId,
      userId,
      options.required || options.critical === true ? 1 : 0,
      options.critical === true ? 1 : 0,
      options.status ?? "open",
      resolved ? 1 : 0,
      resolved ? 1 : 0,
      userId,
      resolved ? 1 : 0,
      taskId,
    )
    .run();
  return blockerId;
}

export interface FlowActivityRow {
  kind: string;
  from_status: string | null;
  to_status: string | null;
  reason: string | null;
  actor_user_id: string;
  project_id: string;
}

/** Activity rows of a task, oldest first. */
export async function readFlowActivity(taskId: string): Promise<FlowActivityRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT kind, from_status, to_status, reason, actor_user_id, project_id
     FROM task_activity WHERE task_id = ? ORDER BY rowid`,
  )
    .bind(taskId)
    .all<FlowActivityRow>();
  return results;
}

export interface FlowNotificationRow {
  kind: string;
  recipient_user_id: string;
  actor_user_id: string;
  project_id: string;
  source_version: number | null;
}

/** Notification rows about a task, oldest first. */
export async function readFlowNotifications(taskId: string): Promise<FlowNotificationRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT kind, recipient_user_id, actor_user_id, project_id, source_version
     FROM notification WHERE task_id = ? ORDER BY rowid`,
  )
    .bind(taskId)
    .all<FlowNotificationRow>();
  return results;
}

export interface FlowLedgerCounts {
  activities: number;
  notifications: number;
  evidence: number;
  checklistItems: number;
  auditEvents: number;
  mutationReceipts: number;
  outboxEvents: number;
}

export async function countFlowLedger(): Promise<FlowLedgerCounts> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM task_activity) AS activities,
            (SELECT COUNT(*) FROM notification) AS notifications,
            (SELECT COUNT(*) FROM task_evidence) AS evidence,
            (SELECT COUNT(*) FROM task_checklist_item) AS checklistItems,
            (SELECT COUNT(*) FROM audit_event) AS auditEvents,
            (SELECT COUNT(*) FROM mutation_receipt) AS mutationReceipts,
            (SELECT COUNT(*) FROM outbox_event) AS outboxEvents`,
  ).first<FlowLedgerCounts>();
  if (row === null) {
    throw new Error("task flow ledger count returned no row");
  }
  return row;
}

/**
 * Asserts that every `task_activity` and `notification` row carries the
 * project of the task it names (each child row's `project_id` is derived by
 * the guard, never sent), and returns how many rows were checked.
 */
export async function expectEveryChildInItsTaskProject(): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT child.project_id AS child_project, task.project_id AS task_project
     FROM (SELECT task_id, project_id FROM task_activity
           UNION ALL SELECT task_id, project_id FROM notification WHERE task_id IS NOT NULL) AS child
     INNER JOIN task ON task.id = child.task_id`,
  ).all<{ child_project: string; task_project: string }>();
  for (const row of results) {
    expect(row.child_project).toBe(row.task_project);
  }
  return results.length;
}

/** Tombstones a synthetic file (`file_object.deleted_at`), keeping its revisions. */
export async function tombstoneFlowFile(fileId: string, userId: string): Promise<void> {
  const result = await env.DB.prepare(
    "UPDATE file_object SET deleted_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), deleted_by_user_id = ? WHERE id = ?",
  )
    .bind(userId, fileId)
    .run();
  if (result.meta.changes !== 1) {
    throw new Error(`file ${fileId} was not present`);
  }
}

/**
 * `body` as JSON text plus a raw `"__proto__":1` member; in an object literal
 * `__proto__` would set the prototype instead of adding a key.
 */
export function withRawProtoKey(body: Record<string, unknown>): string {
  return `${JSON.stringify(body).slice(0, -1)},"__proto__":1}`;
}

/** Asserts a 422 that names exactly `field`, checked by own keys. */
export async function expectUnknownFlowField(response: Response, field: string): Promise<void> {
  expect(response.status).toBe(422);
  const body = (await response.json()) as { ok: boolean; error: string; fieldErrors: Record<string, string[]> };
  expect(body.ok).toBe(false);
  expect(body.error).toBe("VALIDATION_FAILED");
  expect(Object.keys(body.fieldErrors)).toEqual([field]);
  expect(Object.getOwnPropertyDescriptor(body.fieldErrors, field)?.value).toEqual(["This field is not accepted."]);
}
