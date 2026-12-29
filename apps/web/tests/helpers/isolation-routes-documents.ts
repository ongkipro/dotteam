import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/documents.ts` (`documentsApi`, TASK-137). The outline names its scope
// in the query, a create in its body.

export const DOCUMENTS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/documents`, "restricted-detail", (t) => `${V1}/documents?scopeType=project&projectId=${enc(t.projectId)}`),
  route("POST", `${V1}/documents`, "restricted-detail", () => `${V1}/documents`, (t) => ({ scope: { scopeType: "project", projectId: t.projectId }, title: "Isolation document", bodyMarkdown: "Isolation text" })),
  route("GET", `${V1}/documents/:documentId`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}`),
  route("PATCH", `${V1}/documents/:documentId`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}`, () => ({ reviewDueOn: "2099-06-20", ...version() })),
  route("GET", `${V1}/documents/:documentId/versions/:version`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/versions/1`),
  route("GET", `${V1}/documents/:documentId/revisions`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/revisions`),
  route("GET", `${V1}/documents/:documentId/revisions/:revision`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/revisions/1`),
  route("POST", `${V1}/documents/:documentId/revisions`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/revisions`, () => ({ baseRevision: 1, title: "Isolation document", bodyMarkdown: "Isolation change", ...version() })),
  route("POST", `${V1}/documents/:documentId/publish`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/publish`, () => ({ revision: 1, changeNote: "Isolation note", ...version() })),
  route("POST", `${V1}/documents/:documentId/restore`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/restore`, () => ({ publishedVersion: 1, changeNote: "Isolation note", ...version() })),
  route("POST", `${V1}/documents/:documentId/archive`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/archive`, version),
  route("POST", `${V1}/documents/:documentId/unarchive`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/unarchive`, version),
  route("POST", `${V1}/documents/:documentId/tasks`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/tasks`, (t) => ({ taskId: t.predecessorTaskId, ...version() })),
  route("DELETE", `${V1}/documents/:documentId/tasks/:taskId`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/tasks/${enc(t.documentTaskId)}`, version),
  route("POST", `${V1}/documents/:documentId/attachments`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/attachments`, (t) => ({ fileRevisionId: t.revisionId, ...version() })),
  route("DELETE", `${V1}/documents/:documentId/attachments/:attachmentId`, "restricted-detail", (t) => `${V1}/documents/${enc(t.documentId)}/attachments/${enc(t.attachmentId)}`, version),
];
