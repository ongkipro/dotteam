import { PROBE_REASON, V1, enc, route, type IsolationRoute } from "./isolation-routes-core";

// `worker/blockers.ts` (`blockersApi`): the TASK-087 isolation catalogue
// entries of this module (split per module by TASK-097).

export const BLOCKERS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("POST", `${V1}/tasks/:taskId/blockers`, "write", (t) => `${V1}/tasks/${enc(t.taskId)}/blockers`, () => ({
    impact: "Isolation probe impact",
    nextAction: "Isolation probe next action",
    followUpDate: "2099-06-20",
  })),
  route("PATCH", `${V1}/blockers/:blockerId`, "write", (t) => `${V1}/blockers/${enc(t.blockerId)}`, () => ({
    expectedVersion: 1,
    nextAction: "Isolation probe next action",
  })),
  route("POST", `${V1}/blockers/:blockerId/resolve`, "write", (t) => `${V1}/blockers/${enc(t.blockerId)}/resolve`, () => ({
    expectedVersion: 1,
    resolutionReason: PROBE_REASON,
  })),
  route("GET", `${V1}/projects/:projectId/blockers`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/blockers`),
];
