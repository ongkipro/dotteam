import { env } from "cloudflare:workers";
import { resetCoordinationTables } from "./db-coordination-reset";
import {
  EXEC_PROJECTS,
  EXEC_TASKS,
  EXEC_TEAMS,
  EXEC_USERS,
  insertTask,
  seedExecutionFixture,
} from "./db-mutation-execution-fixture";

// Synthetic TASK-078 coordination fixture for the guarded-mutation tests, on
// top of the TASK-057 execution fixture (`db-mutation-execution-fixture.ts`):
// project P is shared by team X (Director D, Staff S, ...) and team Y (CTO Y),
// owned by the workspace `owner`; project Q is shared by team Y and team Z,
// owned by CTO Y (team Y only). Task T2 is a second task in P.

export const COORD_TASKS = Object.freeze({ ...EXEC_TASKS, t2: "exec-task-t2" });
export { EXEC_PROJECTS as COORD_PROJECTS, EXEC_TEAMS as COORD_TEAMS, EXEC_USERS as COORD_USERS };

/** Clears coordination rows, then seeds the execution fixture plus the extra team links and task. */
export async function seedCoordinationFixture(): Promise<void> {
  await resetCoordinationTables();
  await seedExecutionFixture();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(EXEC_PROJECTS.p, EXEC_TEAMS.y),
    env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(EXEC_PROJECTS.q, EXEC_TEAMS.z),
  ]);
  await insertTask(COORD_TASKS.t2, EXEC_PROJECTS.p, { status: "done", assigneeUserId: EXEC_USERS.staff });
}

export async function insertMilestone(
  id: string,
  projectId: string,
  status: "active" | "verified" | "excluded" = "active",
): Promise<void> {
  const verified = status === "verified";
  await env.DB.prepare(
    `INSERT INTO milestone (id, project_id, name, name_normalized, weight, target_date, status, verified_at, verified_by_user_id, created_by_user_id)
     VALUES (?, ?, ?, ?, 10, '2026-12-31', ?, ?, ?, ?)`,
  )
    .bind(
      id,
      projectId,
      `Milestone ${id}`,
      `milestone ${id}`,
      status,
      verified ? "2026-12-21T09:30:00Z" : null,
      verified ? EXEC_USERS.director : null,
      EXEC_USERS.director,
    )
    .run();
}

export async function linkMilestoneTask(milestoneId: string, taskId: string, required = true): Promise<void> {
  await env.DB.prepare("INSERT INTO milestone_task (task_id, milestone_id, required) VALUES (?, ?, ?)")
    .bind(taskId, milestoneId, required ? 1 : 0)
    .run();
}

export async function insertHandover(
  id: string,
  projectId: string,
  teams: { sending: string; receiving: string },
  status: "draft" | "offered" | "acknowledged" = "draft",
): Promise<void> {
  const custody = status === "acknowledged" ? teams.receiving : teams.sending;
  await env.DB.prepare(
    `INSERT INTO handover (id, project_id, title, title_normalized, sending_team_id, receiving_team_id, custody_team_id,
       status, created_by_user_id, offered_at, acknowledged_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      projectId,
      `Handover ${id}`,
      `handover ${id}`,
      teams.sending,
      teams.receiving,
      custody,
      status,
      EXEC_USERS.staff,
      status === "draft" ? null : "2026-12-18T09:00:00Z",
      status === "acknowledged" ? "2026-12-19T09:00:00Z" : null,
    )
    .run();
}

export async function insertComment(
  id: string,
  parent: { taskId: string } | { updateId: string },
  options: { projectId: string; replyTo?: string },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO comment (id, task_id, project_update_id, project_id, reply_to_comment_id, author_user_id, body)
     VALUES (?, ?, ?, ?, ?, ?, 'Synthetic comment')`,
  )
    .bind(
      id,
      "taskId" in parent ? parent.taskId : null,
      "updateId" in parent ? parent.updateId : null,
      options.projectId,
      options.replyTo ?? null,
      EXEC_USERS.staff,
    )
    .run();
}

/** Runs one SQL condition alone; `true` when it holds. */
export async function conditionHolds(condition: { sql: string; params: (string | null)[] }): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT ${condition.sql} AS holds`)
    .bind(...condition.params)
    .first<{ holds: number }>();
  return row?.holds === 1;
}

/** Counts rows of one table; `where` is fixed test SQL. */
export async function countRows(table: string, where = "1 = 1", ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`)
    .bind(...params)
    .first<{ total: number }>();
  return row?.total ?? 0;
}
