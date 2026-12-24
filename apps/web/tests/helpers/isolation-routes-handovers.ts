import { COORD_TEAMS } from "./coordination-fixture";
import { PROBE_REASON, V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/handovers.ts` (`handoversApi`): the TASK-087 isolation catalogue
// entries of this module (split per module by TASK-097).

export const HANDOVERS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/projects/:projectId/handovers`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/handovers`),
  route("POST", `${V1}/projects/:projectId/handovers`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/handovers`, () => ({
    title: "Isolation probe handover",
    sendingTeamId: COORD_TEAMS.delivery,
    receivingTeamId: COORD_TEAMS.design,
  })),
  route("GET", `${V1}/handovers/:handoverId`, "detail", (t) => `${V1}/handovers/${enc(t.handoverId)}`),
  route("PATCH", `${V1}/handovers/:handoverId`, "write", (t) => `${V1}/handovers/${enc(t.handoverId)}`, () => ({
    expectedVersion: 1,
    title: "Isolation probe handover",
  })),
  route("POST", `${V1}/handovers/:handoverId/offer`, "write", (t) => `${V1}/handovers/${enc(t.handoverId)}/offer`, version),
  route(
    "POST",
    `${V1}/handovers/:handoverId/request-changes`,
    "write",
    (t) => `${V1}/handovers/${enc(t.handoverId)}/request-changes`,
    () => ({ expectedVersion: 1, reason: PROBE_REASON }),
  ),
  route(
    "POST",
    `${V1}/handovers/:handoverId/acknowledge`,
    "write",
    (t) => `${V1}/handovers/${enc(t.handoverId)}/acknowledge`,
    version,
  ),
  route("POST", `${V1}/handovers/:handoverId/close`, "write", (t) => `${V1}/handovers/${enc(t.handoverId)}/close`, version),
  route("POST", `${V1}/handovers/:handoverId/cancel`, "write", (t) => `${V1}/handovers/${enc(t.handoverId)}/cancel`, () => ({
    expectedVersion: 1,
    reason: PROBE_REASON,
  })),
];
