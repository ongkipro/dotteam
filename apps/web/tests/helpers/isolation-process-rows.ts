import { env } from "cloudflare:workers";
import { COORD_MILESTONES, COORD_PROJECTS, COORD_TASKS, COORD_TEAMS, COORD_USERS } from "./coordination-fixture";

// TASK-137 rows of the optional modules for the isolation fixture: one of each
// record on the Shared and on the Design Private side, all four modules on.
// Documents, runs, requests and scope changes belong to the project of their
// side; a workflow never does, so it belongs to one team of it, Delivery or
// Design. The clients are linked to the two projects.

/**
 * Ids of the process routes. Hidden ids only: other suites take every value of a
 * side for one, so a version number or a module id does not belong here.
 */
export interface IsolationProcessTargets {
  documentId: string;
  documentTaskId: string;
  attachmentId: string;
  workflowId: string;
  runId: string;
  runStepId: string;
  runEvidenceId: string;
  clientId: string;
  contactId: string;
  requestId: string;
  scopeChangeId: string;
  viewId: string;
}

const processTargetsOf = (side: "shared" | "design", taskId: string): IsolationProcessTargets => ({
  documentId: `iso-document-${side}`,
  documentTaskId: taskId,
  attachmentId: `iso-attachment-${side}`,
  workflowId: `iso-workflow-${side}`,
  runId: `iso-run-${side}`,
  runStepId: `iso-run-step-${side}`,
  runEvidenceId: `iso-run-evidence-${side}`,
  clientId: `iso-client-${side}`,
  contactId: `iso-contact-${side}`,
  requestId: `iso-request-${side}`,
  scopeChangeId: `iso-scope-change-${side}`,
  viewId: `iso-view-${side}`,
});

export const ISOLATION_PROCESS_TARGETS = Object.freeze({
  shared: processTargetsOf("shared", COORD_TASKS.shared),
  design: processTargetsOf("design", COORD_TASKS.designPrivate),
});

export const ISOLATION_ABSENT_PROCESS_TARGETS: IsolationProcessTargets = Object.freeze({
  documentId: "iso-absent-document",
  documentTaskId: "iso-absent-document-task",
  attachmentId: "iso-absent-attachment",
  workflowId: "iso-absent-workflow",
  runId: "iso-absent-run",
  runStepId: "iso-absent-run-step",
  runEvidenceId: "iso-absent-run-evidence",
  clientId: "iso-absent-client",
  contactId: "iso-absent-contact",
  requestId: "iso-absent-request",
  scopeChangeId: "iso-absent-scope-change",
  viewId: "iso-absent-view",
});

/** Ids that must not reach a reader outside `side`; the linked task is one of the coordination fixture. */
export function isolationProcessTokens(side: "shared" | "design"): string[] {
  const targets = ISOLATION_PROCESS_TARGETS[side];
  return Object.entries(targets)
    .filter(([name]) => name !== "documentTaskId")
    .map(([, id]) => id);
}

const AT = "2026-12-01T03:00:00Z";
const STEP_KEY = "isolation-step";

function insert(table: string, values: Record<string, string | number | null>, verb = "INSERT"): D1PreparedStatement {
  const names = Object.keys(values);
  return env.DB.prepare(`${verb} INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).bind(
    ...Object.values(values),
  );
}

function sideStatements(side: "shared" | "design", ownerUserId: string): D1PreparedStatement[] {
  const ids = ISOLATION_PROCESS_TARGETS[side];
  const design = side === "design";
  const projectId = design ? COORD_PROJECTS.designPrivate : COORD_PROJECTS.shared;
  const teamId = design ? COORD_TEAMS.design : COORD_TEAMS.delivery;
  const leader = design ? COORD_USERS.designCto : COORD_USERS.deliveryDirector;
  const staff = design ? COORD_USERS.designStaff : COORD_USERS.dualStaff;
  const title = `Isolation ${side}`;
  const normalized = title.toLowerCase();
  const fileId = `iso-document-file-${side}`;
  const revisionId = `iso-document-file-revision-${side}`;
  const objectKey = `files/${fileId}/${revisionId}`;
  const filename = `${side}.pdf`;
  return [
    // An attachment of its own, so a rule about attached files never meets the uploads of the fixture.
    // File rows outlive a reset of the fixture. There is no stored object.
    insert(
      "upload_reservation",
      { id: revisionId, kind: "create", file_object_id: fileId, object_key: objectKey, original_filename: filename, declared_byte_size: 1024, status: "attached", reserved_by_user_id: ownerUserId },
      "INSERT OR IGNORE",
    ),
    insert("file_object", { id: fileId, created_by_user_id: ownerUserId }, "INSERT OR IGNORE"),
    insert(
      "file_revision",
      { id: revisionId, file_object_id: fileId, revision_number: 1, object_key: objectKey, original_filename: filename, content_type: "application/pdf", byte_size: 1024, sha256: "c".repeat(64), created_by_user_id: ownerUserId },
      "INSERT OR IGNORE",
    ),
    insert("document", { id: ids.documentId, scope_type: "project", project_id: projectId, title, title_normalized: normalized, owner_user_id: staff, current_revision: 1, published_version: 1, published_revision: 1, created_by_user_id: staff, created_at: AT, updated_at: AT }),
    insert("document_revision", { document_id: ids.documentId, revision: 1, title, body_markdown: "Isolation text", created_by_user_id: staff }),
    insert("document_publication", { document_id: ids.documentId, version: 1, revision: 1, title, title_normalized: normalized, search_text: normalized, excerpt: "Isolation text", published_by_user_id: leader }),
    insert("document_task", { document_id: ids.documentId, task_id: ids.documentTaskId, added_by_user_id: staff }),
    insert("document_attachment", { id: ids.attachmentId, document_id: ids.documentId, file_revision_id: revisionId, added_by_user_id: ownerUserId }),
    insert("workflow", { id: ids.workflowId, scope_type: "team", team_id: teamId, name: title, name_normalized: normalized, published_draft_revision: 1, latest_version: 1, created_by_user_id: leader, created_at: AT, updated_at: AT }),
    insert("workflow_version", { workflow_id: ids.workflowId, version: 1, name: title, name_normalized: normalized, step_count: 1, published_by_user_id: leader }),
    insert("workflow_version_step", { id: `iso-version-step-${side}`, workflow_id: ids.workflowId, version: 1, position: 1, step_key: STEP_KEY, title: "Isolation step", instructions: "Isolation instructions", evidence_rule: "none" }),
    insert("workflow_run", { id: ids.runId, workflow_id: ids.workflowId, pinned_version: 1, scope_type: "project", project_id: projectId, name: title, name_normalized: normalized, owner_user_id: staff, started_by_user_id: staff, created_at: AT, updated_at: AT }),
    insert("workflow_run_step", { id: ids.runStepId, run_id: ids.runId, version_step_id: `iso-version-step-${side}`, step_key: STEP_KEY, position: 1, status: "active", assignee_user_id: staff, activated_at: AT }),
    insert("workflow_step_evidence", { id: ids.runEvidenceId, run_step_id: ids.runStepId, attempt: 1, kind: "external_url", url: "https://example.test/proof", added_by_user_id: staff }),
    insert("workflow_run_event", { id: `iso-run-event-${side}`, run_id: ids.runId, kind: "run_started", actor_user_id: staff }),
    insert("client", { id: ids.clientId, name: `Isolation client ${side}`, name_normalized: `isolation client ${side}`, created_by_user_id: ownerUserId, created_at: AT, updated_at: AT }),
    insert("client_contact", { id: ids.contactId, client_id: ids.clientId, name: `Isolation contact ${side}` }),
    env.DB.prepare("UPDATE project SET client_id = ? WHERE id = ?").bind(ids.clientId, projectId),
    insert("intake_item", { id: ids.requestId, kind: "request", title, title_normalized: normalized, project_id: projectId, client_id: ids.clientId, status: "out_of_scope", captured_by_user_id: staff, created_at: AT, updated_at: AT }),
    insert("scope_change", { id: ids.scopeChangeId, intake_item_id: ids.requestId, project_id: projectId, base_baseline_version: 1, schedule_impact_days: 5, cost_impact_idr: 2_500_000, reason: "Isolation reason", proposed_by_user_id: leader }),
    insert("saved_view", { id: ids.viewId, user_id: staff, surface: "projects", name: title, name_normalized: normalized, filters_json: "{}" }),
  ];
}

/** Call after `resetProcessTables()` and once the coordination and isolation records stand. */
export function isolationProcessStatements(ownerUserId: string): D1PreparedStatement[] {
  return [
    env.DB.prepare("UPDATE workspace_module SET enabled = 1"),
    // The scope change of Design needs a plan to stand on, as the Shared one has.
    insert("project_baseline", { id: "iso-baseline-design-v1", project_id: COORD_PROJECTS.designPrivate, baseline_version: 1, created_by_user_id: ownerUserId }),
    insert("project_baseline_milestone", { project_baseline_id: "iso-baseline-design-v1", milestone_id: COORD_MILESTONES.designPrivate, weight: 1 }),
    ...sideStatements("shared", ownerUserId),
    ...sideStatements("design", ownerUserId),
  ];
}
