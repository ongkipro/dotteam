import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/client-sharing.ts` (`clientSharingApi`, TASK-101): share links,
// archive, unarchive and publication cadence. The link list is a leader-only
// read, so it is a `scoped-read` like `/members/:userId/owned-projects`: a
// `detail` read must be `200` for every member inside the project, and `Staff`
// gets `403` here (`share-link-api.test.ts` pins hidden `404` and Staff `403`).
// The revoke path names no real link: a hidden project is `404` before its
// links are read.

const sharing = (projectId: string, suffix: string) => `${V1}/projects/${enc(projectId)}/${suffix}`;

export const CLIENT_SHARING_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/projects/:projectId/share-links`, "scoped-read", (t) => sharing(t.projectId, "share-links")),
  route("POST", `${V1}/projects/:projectId/share-links`, "write", (t) => sharing(t.projectId, "share-links"), () => ({
    label: "Isolation probe link",
  })),
  route(
    "POST",
    `${V1}/projects/:projectId/share-links/revocations`,
    "write",
    (t) => sharing(t.projectId, "share-links/revocations"),
    () => ({}),
  ),
  route(
    "POST",
    `${V1}/projects/:projectId/share-links/:linkId/revoke`,
    "write",
    (t) => sharing(t.projectId, "share-links/isolation-probe-link/revoke"),
    version,
  ),
  route("POST", `${V1}/projects/:projectId/archive`, "write", (t) => sharing(t.projectId, "archive"), version),
  route("POST", `${V1}/projects/:projectId/unarchive`, "write", (t) => sharing(t.projectId, "unarchive"), version),
  route(
    "PUT",
    `${V1}/projects/:projectId/publication-cadence`,
    "write",
    (t) => sharing(t.projectId, "publication-cadence"),
    () => ({ cadenceDays: 7, expectedVersion: 1 }),
  ),
];
