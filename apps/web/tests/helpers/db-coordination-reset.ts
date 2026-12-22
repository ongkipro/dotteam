import { env } from "cloudflare:workers";

// TASK-076 coordination tables (0006), children before parents because D1
// enforces foreign keys: notifications point at handovers, so `notification`
// goes before `handover`; assignments point at comments, links at tasks and
// milestones. Call before `resetExecutionTables()` and `resetDomainTables()`,
// which delete the tasks, comments, projects, teams and users these rows
// reference.
export const COORDINATION_TABLES_CHILD_FIRST = [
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
  "outbox_dispatch_receipt",
  "job_run",
] as const;

export async function resetCoordinationTables(): Promise<void> {
  await env.DB.batch(
    COORDINATION_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}
