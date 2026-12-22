import { env } from "cloudflare:workers";
import { expect } from "vitest";
import type { ProjectApiMember } from "./project-fixture";
import { flowApi } from "./task-flow-fixture";

// Synthetic TASK-083 dependency and reopen helpers (public repository:
// `dotteam.test` only), on top of the TASK-060 task API fixture
// (`setupTaskApiFixture`). Links, milestones and baselines are written with
// direct SQL so each test starts from a known state; the commands under test
// write only through the API.

export interface SeededDependency {
  id: string;
  projectId: string;
  predecessorTaskId: string;
  successorTaskId: string;
  createdByUserId: string;
  createdAt?: string;
}

export async function insertDependencies(links: readonly SeededDependency[]): Promise<void> {
  await env.DB.batch(
    links.map((link) =>
      env.DB.prepare(
        `INSERT INTO task_dependency (id, project_id, predecessor_task_id, successor_task_id, created_by_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(
        link.id,
        link.projectId,
        link.predecessorTaskId,
        link.successorTaskId,
        link.createdByUserId,
        link.createdAt ?? "2026-12-20T08:00:00Z",
      ),
    ),
  );
}

export interface DependencyRow {
  id: string;
  project_id: string;
  predecessor_task_id: string;
  successor_task_id: string;
  created_by_user_id: string;
}

export async function readDependencies(): Promise<DependencyRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, project_id, predecessor_task_id, successor_task_id, created_by_user_id
     FROM task_dependency ORDER BY predecessor_task_id, successor_task_id`,
  ).all<DependencyRow>();
  return results;
}

/** Whether the stored links contain a cycle (a task reaching itself). */
export async function storedDependencyCycle(): Promise<boolean> {
  const row = await env.DB.prepare(
    `WITH RECURSIVE walk(start_id, task_id) AS (
       SELECT predecessor_task_id, successor_task_id FROM task_dependency
       UNION
       SELECT walk.start_id, link.successor_task_id FROM task_dependency AS link
         INNER JOIN walk ON link.predecessor_task_id = walk.task_id)
     SELECT EXISTS (SELECT 1 FROM walk WHERE start_id = task_id) AS cyclic`,
  ).first<{ cyclic: number }>();
  return row?.cyclic === 1;
}

/** `POST /api/v1/tasks/:taskId/dependencies` as `member`. */
export function addDependencyAs(
  member: ProjectApiMember,
  successorTaskId: string,
  body: unknown,
  idempotencyKey?: string,
): Promise<Response> {
  return flowApi(member, `/api/v1/tasks/${successorTaskId}/dependencies`, {
    body,
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  });
}

/** `DELETE /api/v1/tasks/:taskId/dependencies/:dependencyId` as `member`. */
export function removeDependencyAs(
  member: ProjectApiMember,
  successorTaskId: string,
  dependencyId: string,
  body: unknown,
  idempotencyKey?: string,
): Promise<Response> {
  return flowApi(member, `/api/v1/tasks/${successorTaskId}/dependencies/${dependencyId}`, {
    method: "DELETE",
    body,
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  });
}

export interface SeededMilestone {
  id: string;
  projectId: string;
  name?: string;
  weight: number;
  status: "active" | "verified";
  createdByUserId: string;
  version?: number;
}

/**
 * Inserts milestones and one baseline `v1` holding them with their weights,
 * so the project reports a known weighted progress.
 */
export async function insertMilestonesWithBaseline(
  baselineId: string,
  milestones: readonly SeededMilestone[],
): Promise<void> {
  const [first] = milestones;
  if (first === undefined) {
    throw new Error("a baseline needs at least one milestone");
  }
  await env.DB.batch([
    ...milestones.map((milestone) => {
      const name = milestone.name ?? `Synthetic ${milestone.id}`;
      return env.DB.prepare(
        `INSERT INTO milestone (id, project_id, name, name_normalized, criteria, weight, target_date, status,
           verified_at, verified_by_user_id, created_by_user_id, version)
         VALUES (?, ?, ?, ?, '', ?, '2027-02-01', ?, ?, ?, ?, ?)`,
      ).bind(
        milestone.id,
        milestone.projectId,
        name,
        name.toLowerCase(),
        milestone.weight,
        milestone.status,
        milestone.status === "verified" ? "2026-12-20T09:00:00Z" : null,
        milestone.status === "verified" ? milestone.createdByUserId : null,
        milestone.createdByUserId,
        milestone.version ?? 1,
      );
    }),
    env.DB.prepare(
      `INSERT INTO project_baseline (id, project_id, baseline_version, reason, created_by_user_id)
       VALUES (?, ?, 1, NULL, ?)`,
    ).bind(baselineId, first.projectId, first.createdByUserId),
    ...milestones.map((milestone) =>
      env.DB.prepare(
        "INSERT INTO project_baseline_milestone (project_baseline_id, milestone_id, weight) VALUES (?, ?, ?)",
      ).bind(baselineId, milestone.id, milestone.weight),
    ),
  ]);
}

export async function linkMilestoneTasks(
  milestoneId: string,
  links: readonly { taskId: string; required: boolean }[],
): Promise<void> {
  await env.DB.batch(
    links.map((link) =>
      env.DB.prepare("INSERT INTO milestone_task (task_id, milestone_id, required) VALUES (?, ?, ?)").bind(
        link.taskId,
        milestoneId,
        link.required ? 1 : 0,
      ),
    ),
  );
}

export interface MilestoneStateRow {
  id: string;
  status: string;
  verified_at: string | null;
  verified_by_user_id: string | null;
  version: number;
}

export async function readMilestoneState(milestoneId: string): Promise<MilestoneStateRow | null> {
  return env.DB.prepare(
    "SELECT id, status, verified_at, verified_by_user_id, version FROM milestone WHERE id = ?",
  )
    .bind(milestoneId)
    .first<MilestoneStateRow>();
}

/** Status and version of each task, by id. */
export async function readTaskStates(taskIds: readonly string[]): Promise<Record<string, [string, number]>> {
  const { results } = await env.DB.prepare(
    `SELECT id, status, version FROM task WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`,
  )
    .bind(JSON.stringify(taskIds))
    .all<{ id: string; status: string; version: number }>();
  return Object.fromEntries(results.map((row) => [row.id, [row.status, row.version]]));
}

/** The audit, receipt, outbox, activity and notification row counts plus the link count. */
export async function countDependencyLedger(): Promise<Record<string, number>> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM task_dependency) AS links,
            (SELECT COUNT(*) FROM task_activity) AS activities,
            (SELECT COUNT(*) FROM notification) AS notifications,
            (SELECT COUNT(*) FROM audit_event) AS auditEvents,
            (SELECT COUNT(*) FROM mutation_receipt) AS mutationReceipts,
            (SELECT COUNT(*) FROM outbox_event) AS outboxEvents`,
  ).first<Record<string, number>>();
  expect(row).not.toBeNull();
  return row ?? {};
}

/** Demotes or restores a member's role directly (a concurrent role change). */
export async function setMemberRole(userId: string, role: "owner" | "director" | "cto" | "staff"): Promise<void> {
  await env.DB.prepare("UPDATE member SET role = ? WHERE user_id = ?").bind(role, userId).run();
}
