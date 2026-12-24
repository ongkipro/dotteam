import { V1, enc, route, type IsolationRoute } from "./isolation-routes-core";

// `worker/inbox.ts` (`inboxApi`): the TASK-087 isolation catalogue entries of
// this module (split per module by TASK-097).

export const INBOX_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/inbox`, "collection", () => `${V1}/inbox?tab=action`),
  route("GET", `${V1}/inbox/unread-count`, "collection", () => `${V1}/inbox/unread-count`),
  route("POST", `${V1}/inbox/read-all`, "collection", () => `${V1}/inbox/read-all`),
  route("POST", `${V1}/inbox/:notificationId/read`, "write", (t) => `${V1}/inbox/${enc(t.notificationId)}/read`),
  route("GET", `${V1}/me/work`, "collection", () => `${V1}/me/work`),
];
