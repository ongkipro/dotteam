import { sendFileRequest, sendUpload, syntheticPng } from "./files-fixtures";
import { PROBE_REASON, V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/index.ts` (identity, files, projects, teams, members and member
// admin, registered on `app` directly): the TASK-087 isolation catalogue
// entries of this module (split per module by TASK-097).

export const INDEX_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/me`, "collection", () => `${V1}/me`),
  route("POST", `${V1}/files`, "collection", () => `${V1}/files`),
  {
    method: "POST",
    route: `${V1}/files/:fileId/revisions`,
    kind: "write",
    path: (t) => `${V1}/files/${enc(t.fileId)}/revisions`,
    send: (member, t) => sendUpload({ cookie: member.cookie, filename: "iso-probe.png", body: syntheticPng(), fileId: t.fileId }),
  },
  {
    method: "DELETE",
    route: `${V1}/files/:fileId`,
    kind: "write",
    path: (t) => `${V1}/files/${enc(t.fileId)}`,
    send: (member, t) => sendFileRequest("DELETE", `${V1}/files/${enc(t.fileId)}`, member.cookie),
  },
  route("GET", `${V1}/projects/summary`, "collection", () => `${V1}/projects/summary`),
  route("GET", `${V1}/projects`, "collection", () => `${V1}/projects`),
  route("POST", `${V1}/projects`, "collection", () => `${V1}/projects`),
  route("GET", `${V1}/projects/:projectId`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}`),
  route("GET", `${V1}/teams`, "collection", () => `${V1}/teams`),
  route("POST", `${V1}/teams`, "collection", () => `${V1}/teams`),
  route("PATCH", `${V1}/teams/:teamId`, "write", (t) => `${V1}/teams/${enc(t.teamId)}`, () => ({
    name: "Isolation renamed team",
    expectedVersion: 1,
  })),
  route("POST", `${V1}/teams/:teamId/members`, "write", (t) => `${V1}/teams/${enc(t.teamId)}/members`, (t) => ({
    userId: t.userId,
    expectedVersion: 1,
  })),
  route(
    "DELETE",
    `${V1}/teams/:teamId/members/:userId`,
    "write",
    (t) => `${V1}/teams/${enc(t.teamId)}/members/${enc(t.userId)}`,
    version,
  ),
  route("GET", `${V1}/members`, "collection", () => `${V1}/members`),
  route("GET", `${V1}/invitations`, "collection", () => `${V1}/invitations`),
  route("GET", `${V1}/members/:userId/owned-projects`, "scoped-read", (t) => `${V1}/members/${enc(t.userId)}/owned-projects`),
  route("PUT", `${V1}/members/:userId/role`, "write", (t) => `${V1}/members/${enc(t.userId)}/role`, () => ({
    role: "staff",
    expectedVersion: 1,
  })),
  route("POST", `${V1}/members/:userId/suspend`, "write", (t) => `${V1}/members/${enc(t.userId)}/suspend`, () => ({
    reason: PROBE_REASON,
    expectedVersion: 1,
  })),
  route("POST", `${V1}/members/:userId/reinstate`, "write", (t) => `${V1}/members/${enc(t.userId)}/reinstate`, version),
  route("POST", `${V1}/members/:userId/remove`, "write", (t) => `${V1}/members/${enc(t.userId)}/remove`, () => ({
    reason: PROBE_REASON,
    expectedVersion: 1,
  })),
  route("PUT", `${V1}/projects/:projectId/owner`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/owner`, (t) => ({
    ownerUserId: t.userId,
    expectedVersion: 1,
  })),
  route("GET", "/files/:fileId", "detail", (t) => `/files/${enc(t.fileId)}`),
  route("GET", "/files/:fileId/revisions/:revisionId", "detail", (t) => `/files/${enc(t.fileId)}/revisions/${enc(t.revisionId)}`),
];
