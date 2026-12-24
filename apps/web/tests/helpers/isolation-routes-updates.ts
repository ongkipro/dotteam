import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/updates.ts` (`updatesApi`): the TASK-087 isolation catalogue entries
// of this module (split per module by TASK-097).

export const UPDATES_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route(
    "GET",
    `${V1}/projects/:projectId/updates/suggestions`,
    "detail",
    (t) => `${V1}/projects/${enc(t.projectId)}/updates/suggestions?periodStart=2026-11-23&periodEnd=2026-11-29`,
  ),
  route("GET", `${V1}/projects/:projectId/updates`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/updates`),
  route("POST", `${V1}/projects/:projectId/updates`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/updates`, () => ({
    periodStart: "2026-11-23",
    periodEnd: "2026-11-29",
    summary: "Isolation probe update",
  })),
  route("GET", `${V1}/updates`, "collection", () => `${V1}/updates`),
  route("GET", `${V1}/updates/:updateId`, "detail", (t) => `${V1}/updates/${enc(t.updateId)}`),
  route("PATCH", `${V1}/updates/:updateId`, "write", (t) => `${V1}/updates/${enc(t.updateId)}`, () => ({
    expectedVersion: 1,
    summary: "Isolation probe update",
  })),
  route("POST", `${V1}/updates/:updateId/post`, "write", (t) => `${V1}/updates/${enc(t.updateId)}/post`, version),
  route("GET", `${V1}/checkins/today`, "collection", () => `${V1}/checkins/today`),
  route("PUT", `${V1}/checkins/today`, "collection", () => `${V1}/checkins/today`),
  route("GET", `${V1}/checkins`, "scoped-read", (t) => `${V1}/checkins?userId=${enc(t.userId)}`),
];
