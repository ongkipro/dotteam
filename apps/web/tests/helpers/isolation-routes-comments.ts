import { PROBE_REASON, V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/comments.ts` (`commentsApi`): the TASK-087 isolation catalogue
// entries of this module (split per module by TASK-097).

export const COMMENTS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/tasks/:taskId/comments`, "detail", (t) => `${V1}/tasks/${enc(t.taskId)}/comments`),
  route("POST", `${V1}/tasks/:taskId/comments`, "write", (t) => `${V1}/tasks/${enc(t.taskId)}/comments`, () => ({
    body: "Isolation probe comment",
  })),
  route("GET", `${V1}/updates/:updateId/comments`, "detail", (t) => `${V1}/updates/${enc(t.updateId)}/comments`),
  route("POST", `${V1}/updates/:updateId/comments`, "write", (t) => `${V1}/updates/${enc(t.updateId)}/comments`, () => ({
    body: "Isolation probe comment",
  })),
  route("POST", `${V1}/comments/:commentId/assign`, "write", (t) => `${V1}/comments/${enc(t.commentId)}/assign`, (t) => ({
    assigneeUserId: t.userId,
  })),
  route(
    "POST",
    `${V1}/comments/:commentId/assignment/acknowledge`,
    "write",
    (t) => `${V1}/comments/${enc(t.commentId)}/assignment/acknowledge`,
    version,
  ),
  route(
    "POST",
    `${V1}/comments/:commentId/assignment/resolve`,
    "write",
    (t) => `${V1}/comments/${enc(t.commentId)}/assignment/resolve`,
    version,
  ),
  route(
    "POST",
    `${V1}/comments/:commentId/assignment/reopen`,
    "write",
    (t) => `${V1}/comments/${enc(t.commentId)}/assignment/reopen`,
    () => ({ expectedVersion: 1, reason: PROBE_REASON }),
  ),
];
