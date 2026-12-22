import { COORD_TEAMS, type CoordinationApiMember } from "./coordination-fixture";
import { sendFileRequest, sendUpload, syntheticPng } from "./files-fixtures";
import { isolationApi, type IsolationMethod, type IsolationTargets } from "./isolation-fixture";

// TASK-087 catalogue of every Batch 01–03 Worker route (`worker/index.ts`
// plus the module sub-apps mounted at `/api/v1`), each with a request that
// is valid apart from authority, so a refusal is never a body or key error.
// `cross-team-isolation-routes.test.ts` pins the catalogue to the registered
// routes, so a new route fails the suite until it is classified here.
//
// Kinds:
// - `detail`: a read of one record or of one project's records named by id;
//   a hidden id must be `404 NOT_FOUND`, exactly like an absent one.
// - `write`: a command on a record named by id; a hidden id must get the
//   same status and error code as an absent one (403 or 404), with no effect.
// - `scoped-read`: a read filtered by a member id (`/checkins?userId`); a
//   hidden member must be answered exactly like an absent one.
// - `collection`: no id in the path; the reader's scope decides the rows
//   (`cross-team-isolation-discovery.test.ts`).

export type IsolationRouteKind = "detail" | "write" | "scoped-read" | "collection";

export interface IsolationRoute {
  method: IsolationMethod;
  /** The pattern as registered, with the `/api/v1` mount prefix. */
  route: string;
  kind: IsolationRouteKind;
  path: (targets: IsolationTargets) => string;
  body?: (targets: IsolationTargets) => unknown;
  /** A transport other than JSON (file upload and file delete). */
  send?: (member: CoordinationApiMember, targets: IsolationTargets) => Promise<Response>;
}

const V1 = "/api/v1";
const enc = encodeURIComponent;
const PROBE_REASON = "Isolation probe reason.";

function route(
  method: IsolationMethod,
  pattern: string,
  kind: IsolationRouteKind,
  path: (targets: IsolationTargets) => string,
  body?: (targets: IsolationTargets) => unknown,
): IsolationRoute {
  return { method, route: pattern, kind, path, body };
}

const version = () => ({ expectedVersion: 1 });

export const ISOLATION_ROUTES: readonly IsolationRoute[] = [
  // worker/index.ts: identity, files, projects, teams, members, member admin.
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

  // worker/tasks.ts
  route("GET", `${V1}/projects/:projectId/tasks`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/tasks`),
  route("POST", `${V1}/projects/:projectId/tasks`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/tasks`, () => ({
    title: "Isolation probe task",
  })),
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

  // worker/blockers.ts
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

  // worker/comments.ts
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

  // worker/updates.ts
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

  // worker/inbox.ts
  route("GET", `${V1}/inbox`, "collection", () => `${V1}/inbox?tab=action`),
  route("GET", `${V1}/inbox/unread-count`, "collection", () => `${V1}/inbox/unread-count`),
  route("POST", `${V1}/inbox/read-all`, "collection", () => `${V1}/inbox/read-all`),
  route("POST", `${V1}/inbox/:notificationId/read`, "write", (t) => `${V1}/inbox/${enc(t.notificationId)}/read`),
  route("GET", `${V1}/me/work`, "collection", () => `${V1}/me/work`),

  // worker/project-plan.ts
  route("POST", `${V1}/projects/:projectId/lifecycle`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/lifecycle`, () => ({
    action: "pause",
    expectedVersion: 1,
    reason: PROBE_REASON,
    nextReviewDate: "2099-07-01",
  })),
  route("PUT", `${V1}/projects/:projectId/teams`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/teams`, (t) => ({
    teamIds: [t.teamId],
    expectedVersion: 1,
  })),
  route("GET", `${V1}/projects/:projectId/baselines`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/baselines`),
  route("POST", `${V1}/projects/:projectId/baselines`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/baselines`, () => ({
    expectedVersion: 1,
    reason: PROBE_REASON,
    addMilestones: [{ name: "Isolation probe milestone", weight: 1, targetDate: "2099-07-01" }],
  })),
  route("GET", `${V1}/projects/:projectId/milestones`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/milestones`),
  route(
    "POST",
    `${V1}/projects/:projectId/milestones/:milestoneId/verify`,
    "write",
    (t) => `${V1}/projects/${enc(t.projectId)}/milestones/${enc(t.milestoneId)}/verify`,
    version,
  ),
  route(
    "PUT",
    `${V1}/projects/:projectId/milestones/:milestoneId/tasks`,
    "write",
    (t) => `${V1}/projects/${enc(t.projectId)}/milestones/${enc(t.milestoneId)}/tasks`,
    (t) => ({ expectedVersion: 1, add: [{ taskId: t.taskId }] }),
  ),
  route("POST", `${V1}/projects/:projectId/period-kpis`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/period-kpis`, () => ({
    name: "Isolation probe KPI",
    periodStart: "2099-06-01",
    periodEnd: "2099-06-30",
    target: 5,
  })),
  route(
    "PATCH",
    `${V1}/projects/:projectId/period-kpis/:kpiId`,
    "write",
    (t) => `${V1}/projects/${enc(t.projectId)}/period-kpis/${enc(t.kpiId)}`,
    () => ({ expectedVersion: 1, name: "Isolation probe KPI" }),
  ),
  route("GET", `${V1}/projects/:projectId/health`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/health`),
  route(
    "POST",
    `${V1}/projects/:projectId/health/override`,
    "write",
    (t) => `${V1}/projects/${enc(t.projectId)}/health/override`,
    () => ({ health: "at_risk", reason: PROBE_REASON, expectedVersion: 1 }),
  ),

  // worker/handovers.ts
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

  // worker/search.ts and worker/coordination.ts
  route("GET", `${V1}/search`, "collection", () => `${V1}/search?q=orbit`),
  route("GET", `${V1}/team-workspaces`, "collection", () => `${V1}/team-workspaces`),
  route("GET", `${V1}/team-workspaces/:teamId`, "detail", (t) => `${V1}/team-workspaces/${enc(t.teamId)}`),
  route("GET", `${V1}/calendar`, "collection", () => `${V1}/calendar?from=2099-06-01&to=2099-06-30`),
  route("GET", `${V1}/weekly-summary`, "collection", () => `${V1}/weekly-summary`),
  route("GET", `${V1}/checkins/missing`, "collection", () => `${V1}/checkins/missing`),

  // worker/jobs.ts
  route("GET", `${V1}/jobs`, "collection", () => `${V1}/jobs`),
  route("POST", `${V1}/jobs/:jobName/run`, "collection", () => `${V1}/jobs/outbox_dispatch/run`),
];

/** `METHOD /pattern` of every catalogued route. */
export function isolationRouteKey(entry: { method: string; route: string }): string {
  return `${entry.method} ${entry.route}`;
}

/** Sends the catalogued request for `entry` as `member` against `targets`. */
export function sendIsolationRoute(
  member: CoordinationApiMember,
  entry: IsolationRoute,
  targets: IsolationTargets,
): Promise<Response> {
  if (entry.send !== undefined) {
    return entry.send(member, targets);
  }
  return isolationApi(member, entry.method, entry.path(targets), entry.body?.(targets));
}
