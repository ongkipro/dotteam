import { env, exports } from "cloudflare:workers";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import worker from "../../worker/index";
import { AUTH_ORIGIN } from "./auth-fixtures";
import { COORDINATION_TABLES_CHILD_FIRST } from "./db-coordination-reset";
import { EXECUTION_TABLES_CHILD_FIRST } from "./db-execution-reset";
import { deleteAllObjects } from "./files-fixtures";

// TASK-080 scheduled-job fixtures: a synthetic workspace written straight to
// D1, outbox events shaped like guarded-mutation output, and a scheduled tick
// through the exported Worker `scheduled()` handler. Synthetic data only.

/** Every table these tests write, children before parents (D1 enforces foreign keys). */
const JOBS_TABLES_CHILD_FIRST = [
  ...COORDINATION_TABLES_CHILD_FIRST,
  ...EXECUTION_TABLES_CHILD_FIRST,
  "file_revision",
  "file_object",
  "upload_reservation",
  "invitation",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
  "project_team",
  "team_membership",
  "project",
  "team",
  "member",
  "session",
  "account",
  "verification",
  "auth_rate_limit",
  "user",
] as const;

export async function resetJobsState(): Promise<void> {
  await env.DB.batch(JOBS_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  await deleteAllObjects();
}

export type JobsRole = "owner" | "director" | "cto" | "staff";

export async function insertJobsUser(userId: string, role: JobsRole, status = "active"): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").bind(
      userId,
      `Synthetic ${userId}`,
      `${userId}@example.test`,
    ),
    env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, ?)").bind(
      `member-${userId}`,
      userId,
      role,
      status,
    ),
  ]);
}

export async function insertJobsTeam(teamId: string, memberIds: readonly string[]): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(teamId, teamId, teamId),
    ...memberIds.map((userId) =>
      env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, userId),
    ),
  ]);
}

export async function insertJobsProject(
  projectId: string,
  ownerUserId: string,
  teamIds: readonly string[],
): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
    ).bind(projectId, projectId, projectId, ownerUserId, ownerUserId),
    ...teamIds.map((teamId) =>
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(projectId, teamId),
    ),
  ]);
}

export async function insertJobsTask(taskId: string, projectId: string, createdByUserId: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO task (id, project_id, title, title_normalized, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(taskId, projectId, taskId, taskId, createdByUserId)
    .run();
}

export interface JobsOutboxEventInput {
  resourceType: string;
  resourceId: string;
  /** `audit_event.actor_id`; `null` writes no audit event at all. */
  actorId: string | null;
  /** Deliberately misleading by default: the dispatcher must never read it. */
  payloadJson?: string;
  attemptCount?: number;
  /** Seconds before now, to order events. */
  ageSeconds?: number;
}

/**
 * Writes an audit event and an outbox event sharing one mutation id, the way
 * a guarded mutation does (`guarded-mutation-batch.ts`). Returns the event id.
 */
export async function insertJobsOutboxEvent(input: JobsOutboxEventInput): Promise<string> {
  const eventId = crypto.randomUUID();
  const mutationId = crypto.randomUUID();
  const payloadJson = input.payloadJson ?? JSON.stringify({ actorId: "jobs-owner", authorized: true });
  const createdAt = `strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-${input.ageSeconds ?? 60} seconds')`;
  const statements = [
    env.DB.prepare(
      `INSERT INTO outbox_event (id, mutation_id, event_type, resource_type, resource_id, resource_version, payload_json, attempt_count, created_at)
       VALUES (?, ?, 'synthetic.updated', ?, ?, 1, ?, ?, ${createdAt})`,
    ).bind(eventId, mutationId, input.resourceType, input.resourceId, payloadJson, input.attemptCount ?? 0),
  ];
  if (input.actorId !== null) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO audit_event (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json)
         VALUES (?, ?, 'web', 'synthetic.updated', ?, ?, 1, ?, '{}')`,
      ).bind(crypto.randomUUID(), input.actorId, input.resourceType, input.resourceId, mutationId),
    );
  }
  await env.DB.batch(statements);
  return eventId;
}

export interface JobsOutboxState {
  status: string;
  attemptCount: number;
  dispatchedAt: string | null;
  receipts: { consumerName: string; outcome: string }[];
}

export async function readJobsOutboxState(eventId: string): Promise<JobsOutboxState> {
  const [events, receipts] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      'SELECT status, attempt_count AS "attemptCount", dispatched_at AS "dispatchedAt" FROM outbox_event WHERE id = ?',
    ).bind(eventId),
    env.DB.prepare(
      'SELECT consumer_name AS "consumerName", outcome FROM outbox_dispatch_receipt WHERE outbox_event_id = ? ORDER BY id',
    ).bind(eventId),
  ]);
  const event = events?.results[0] as { status: string; attemptCount: number; dispatchedAt: string | null } | undefined;
  if (event === undefined) {
    throw new Error(`outbox event ${eventId} missing`);
  }
  return { ...event, receipts: (receipts?.results ?? []) as JobsOutboxState["receipts"] };
}

export async function countJobsRows(table: string, where = "1 = 1", ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`)
    .bind(...params)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

export interface JobsRunRow {
  jobName: string;
  trigger: string;
  status: string;
  processedCount: number;
  errorMessage: string | null;
  triggeredByUserId: string | null;
}

export async function readJobsRuns(jobName?: string): Promise<JobsRunRow[]> {
  const statement = env.DB.prepare(
    `SELECT job_name AS "jobName", trigger, status, processed_count AS "processedCount",
            error_message AS "errorMessage", triggered_by_user_id AS "triggeredByUserId"
     FROM job_run ${jobName === undefined ? "" : "WHERE job_name = ?"} ORDER BY rowid`,
  );
  const { results } = await (jobName === undefined ? statement : statement.bind(jobName)).all<JobsRunRow>();
  return results;
}

/** One Cron tick through the exported Worker handler, at `scheduledTime` (default now). */
export async function runJobsScheduledTick(scheduledTime?: number): Promise<void> {
  const controller = createScheduledController(scheduledTime === undefined ? undefined : { scheduledTime });
  const ctx = createExecutionContext();
  await worker.scheduled(controller, env, ctx);
  await waitOnExecutionContext(ctx);
}

/** A Worker request as a signed-in member (`Origin` set on writes). */
export function jobsApi(
  cookie: string,
  path: string,
  init: { method?: "GET" | "POST"; body?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  const method = init.method ?? "GET";
  const headers = new Headers({ ...init.headers, Cookie: cookie });
  if (method !== "GET") {
    headers.set("Origin", AUTH_ORIGIN);
    headers.set("Content-Type", "application/json");
  }
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, { method, headers, body: init.body });
}
