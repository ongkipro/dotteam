import { messageOf } from "./isolation-routes-conversations";
import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/tasks.ts` (`tasksApi`): the TASK-087 isolation catalogue entries of
// this module (split per module by TASK-097).

export const TASKS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/projects/:projectId/tasks`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/tasks`),
  route("POST", `${V1}/projects/:projectId/tasks`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/tasks`, () => ({
    title: "Isolation probe task",
  })),
  // The source is the message in the project's own discussion, so its readers are the project's.
  route("GET", `${V1}/projects/:projectId/task-audience`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/task-audience?sourceMessageId=${enc(messageOf(t))}`),
  route("GET", `${V1}/projects/:projectId/people`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/people`),
  route("GET", `${V1}/tasks/:taskId`, "detail", (t) => `${V1}/tasks/${enc(t.taskId)}`),
  route("PATCH", `${V1}/tasks/:taskId`, "write", (t) => `${V1}/tasks/${enc(t.taskId)}`, () => ({
    expectedVersion: 1,
    description: "Isolation probe description.",
  })),
  route("PUT", `${V1}/tasks/:taskId/assignee`, "write", (t) => `${V1}/tasks/${enc(t.taskId)}/assignee`, (t) => ({
    assigneeUserId: t.userId,
    expectedVersion: 1,
  })),
  route("GET", `${V1}/tasks/:taskId/source`, "detail", (t) => `${V1}/tasks/${enc(t.taskId)}/source`),
  route("GET", `${V1}/tasks/:taskId/activity`, "detail", (t) => `${V1}/tasks/${enc(t.taskId)}/activity`),
  route("POST", `${V1}/tasks/:taskId/transitions`, "write", (t) => `${V1}/tasks/${enc(t.taskId)}/transitions`, () => ({
    to: "in_review",
    expectedVersion: 1,
  })),
  route("POST", `${V1}/tasks/:taskId/evidence`, "write", (t) => `${V1}/tasks/${enc(t.taskId)}/evidence`, () => ({
    kind: "external_url",
    url: "https://example.test/isolation-proof",
  })),
  route(
    "POST",
    `${V1}/tasks/:taskId/evidence/:evidenceId/withdraw`,
    "write",
    (t) => `${V1}/tasks/${enc(t.taskId)}/evidence/${enc(t.evidenceId)}/withdraw`,
    version,
  ),
  route(
    "POST",
    `${V1}/tasks/:taskId/evidence/:evidenceId/accept`,
    "write",
    (t) => `${V1}/tasks/${enc(t.taskId)}/evidence/${enc(t.evidenceId)}/accept`,
    version,
  ),
  route("POST", `${V1}/tasks/:taskId/checklist`, "write", (t) => `${V1}/tasks/${enc(t.taskId)}/checklist`, () => ({
    label: "Isolation probe step",
  })),
  route(
    "PATCH",
    `${V1}/tasks/:taskId/checklist/:itemId`,
    "write",
    (t) => `${V1}/tasks/${enc(t.taskId)}/checklist/${enc(t.checklistItemId)}`,
    () => ({ expectedVersion: 1, completed: true }),
  ),
  route(
    "DELETE",
    `${V1}/tasks/:taskId/checklist/:itemId`,
    "write",
    (t) => `${V1}/tasks/${enc(t.taskId)}/checklist/${enc(t.checklistItemId)}`,
    version,
  ),
  route("GET", `${V1}/projects/:projectId/dependencies`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/dependencies`),
  route("POST", `${V1}/tasks/:taskId/dependencies`, "write", (t) => `${V1}/tasks/${enc(t.taskId)}/dependencies`, (t) => ({
    predecessorTaskId: t.predecessorTaskId,
    expectedVersion: 1,
  })),
  route(
    "DELETE",
    `${V1}/tasks/:taskId/dependencies/:dependencyId`,
    "write",
    (t) => `${V1}/tasks/${enc(t.taskId)}/dependencies/${enc(t.dependencyId)}`,
    version,
  ),
];
