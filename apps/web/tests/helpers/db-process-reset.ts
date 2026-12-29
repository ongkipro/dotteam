import { env } from "cloudflare:workers";

// TASK-135 tables for documents, workflows, clients and requests (0010),
// children before parents because D1 enforces foreign keys. The older
// `notification` leads the list because its workflow and request alerts point
// at runs, steps, requests and scope changes. Call before
// `resetCoordinationTables()` (a scope change points at a baseline),
// `resetExecutionTables()` and `resetDomainTables()`, which delete the tasks,
// projects, teams and users these rows reference.
export const PROCESS_TABLES_CHILD_FIRST = [
  "notification",
  "workflow_run_event",
  "workflow_run_step_check",
  "workflow_step_evidence",
  "workflow_run_step",
  "workflow_run",
  "workflow_version_step",
  "workflow_version",
  "workflow",
  "document_attachment",
  "document_task",
  "document_publication",
  "document_revision",
  "document",
  "scope_change",
  "intake_item",
  "client_contact",
  "client",
  "saved_view",
  "workspace_module",
] as const;

export async function resetProcessTables(): Promise<void> {
  await env.DB.batch([
    // `project` outlives this reset and is the one older table that points at a client.
    env.DB.prepare("UPDATE project SET client_id = NULL WHERE client_id IS NOT NULL"),
    ...PROCESS_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    // The rows of the migration: every module switched off, at version 1.
    env.DB.prepare("INSERT INTO workspace_module (id) VALUES ('knowledge'), ('workflows'), ('clients'), ('requests')"),
  ]);
}
