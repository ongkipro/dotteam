import { env } from "cloudflare:workers";
import type { IsolationTargets } from "./isolation-fixture";
import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/documents.ts` (`documentsApi`, TASK-137). The outline names its scope
// in the query, a create in its body.

/** The seeded template names no document; the detail lists the templates that do. */
async function linkedByWorkflow({ documentId, workflowId }: IsolationTargets) {
  await env.DB.prepare("UPDATE workflow_version_step SET doc_id = ? WHERE workflow_id = ?").bind(documentId, workflowId).run();
  return {};
}

export const DOCUMENTS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/documents`, "detail", (t) => `${V1}/documents?scopeType=project&projectId=${enc(t.projectId)}`),
  route("POST", `${V1}/documents`, "write", () => `${V1}/documents`, (t) => ({ scope: { scopeType: "project", projectId: t.projectId }, title: "Isolation document", bodyMarkdown: "Isolation text" }), { refusal: 422 }),
  route("GET", `${V1}/documents/:documentId`, "detail", (t) => `${V1}/documents/${enc(t.documentId)}`, undefined, { success: { prepare: linkedByWorkflow } }),
  route("PATCH", `${V1}/documents/:documentId`, "write", (t) => `${V1}/documents/${enc(t.documentId)}`, () => ({ reviewDueOn: "2099-06-20", ...version() })),
  route("GET", `${V1}/documents/:documentId/versions/:version`, "detail", (t) => `${V1}/documents/${enc(t.documentId)}/versions/1`),
  route("GET", `${V1}/documents/:documentId/revisions`, "detail", (t) => `${V1}/documents/${enc(t.documentId)}/revisions`),
  route("GET", `${V1}/documents/:documentId/revisions/:revision`, "detail", (t) => `${V1}/documents/${enc(t.documentId)}/revisions/1`),
  route("POST", `${V1}/documents/:documentId/revisions`, "write", (t) => `${V1}/documents/${enc(t.documentId)}/revisions`, () => ({ baseRevision: 1, title: "Isolation document", bodyMarkdown: "Isolation change", ...version() })),
  route("POST", `${V1}/documents/:documentId/publish`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/publish`, () => ({ revision: 1, changeNote: "Isolation note", ...version() })),
  route("POST", `${V1}/documents/:documentId/restore`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/restore`, () => ({ publishedVersion: 1, changeNote: "Isolation note", ...version() })),
  route("POST", `${V1}/documents/:documentId/archive`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/archive`, version),
  route("POST", `${V1}/documents/:documentId/unarchive`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/unarchive`, version),
  route("POST", `${V1}/documents/:documentId/tasks`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/tasks`, (t) => ({ taskId: t.predecessorTaskId, ...version() })),
  route("DELETE", `${V1}/documents/:documentId/tasks/:taskId`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/tasks/${enc(t.documentTaskId)}`, version),
  route("POST", `${V1}/documents/:documentId/attachments`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/attachments`, (t) => ({ fileRevisionId: t.revisionId, ...version() })),
  route("DELETE", `${V1}/documents/:documentId/attachments/:attachmentId`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/attachments/${enc(t.attachmentId)}`, version),
];
