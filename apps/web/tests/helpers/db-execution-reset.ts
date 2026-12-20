import { env } from "cloudflare:workers";

// TASK-054 daily-execution tables (0005), children before parents because D1
// enforces foreign keys: notifications point at tasks, blockers, comments and
// updates; comments at tasks and updates. Call before `resetDomainTables()`,
// which deletes the projects and users these rows reference.
export const EXECUTION_TABLES_CHILD_FIRST = [
  "notification",
  "comment_mention",
  "comment",
  "project_update_task",
  "project_update_revision",
  "project_update",
  "daily_checkin_task",
  "daily_checkin",
  "task_activity",
  "blocker",
  "task_evidence",
  "task_checklist_item",
  "task",
] as const;

export async function resetExecutionTables(): Promise<void> {
  await env.DB.batch(
    EXECUTION_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}
