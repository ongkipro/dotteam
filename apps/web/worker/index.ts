import { Hono, type MiddlewareHandler } from "hono";
import { apiError, assignRequestId, logFailure } from "./api-error";
import { activityApi } from "./activity";
import {
  API_ME_PATH,
  handleAuthRequest,
  handleMe,
  requireActiveMember,
  requireMcpToken,
  type WorkerEnv,
} from "./auth";
import {
  API_FILE_PATH,
  API_FILE_REVISIONS_PATH,
  API_FILES_PATH,
  FILE_DOWNLOAD_PATH,
  FILE_REVISION_DOWNLOAD_PATH,
  handleCreateFile,
  handleDownloadLatestRevision,
  handleDownloadPinnedRevision,
  handleReplaceFile,
  handleTombstoneFile,
} from "./files";
import { blockersApi } from "./blockers";
import { clientJourneyApi } from "./client-journey";
import { clientSharingApi } from "./client-sharing";
import { clientsApi } from "./clients";
import { commentsApi } from "./comments";
import { conversationsApi } from "./conversations";
import { coordinationApi } from "./coordination";
import { documentsApi } from "./documents";
import { exportsApi } from "./exports";
import { GITHUB_WEBHOOK_BASE_PATH, githubWebhookApp } from "./github-webhook";
import { handoversApi } from "./handovers";
import { API_HEALTH_PATH, createHealthPayload } from "./health";
import { inboxApi } from "./inbox";
import { integrationsApi } from "./integrations";
import { jobsApi } from "./jobs";
import { MCP_BASE_PATH, mcpApp } from "./mcp";
import {
  API_MEMBER_OWNED_PROJECTS_PATH,
  API_MEMBER_REINSTATE_PATH,
  API_MEMBER_REMOVE_PATH,
  API_MEMBER_ROLE_PATH,
  API_MEMBER_SUSPEND_PATH,
  API_PROJECT_OWNER_PATH,
  handleChangeMemberRole,
  handleMemberOwnedProjects,
  handleReassignProjectOwner,
  handleReinstateMember,
  handleRemoveMember,
  handleSuspendMember,
} from "./member-admin";
import {
  API_INVITATIONS_PATH,
  API_MEMBERS_PATH,
  handleListInvitations,
  handleListMembers,
} from "./members";
import { modulesApi } from "./modules";
import {
  API_PROJECT_PATH,
  API_PROJECT_SUMMARY_PATH,
  API_PROJECTS_PATH,
  handleCreateProject,
  handleGetProject,
  handleListProjects,
  handleProjectSummary,
} from "./projects";
import { projectPlanApi } from "./project-plan";
import { PUBLIC_JOURNEY_BASE_PATH, publicJourneyApp } from "./public-journey";
import { limitCommandBody } from "./request-limits";
import { requestsApi } from "./requests";
import { resourceScopesApi } from "./resource-scopes";
import { savedViewsApi } from "./saved-views";
import { runScheduled } from "./scheduled";
import { searchApi } from "./search";
import { tasksApi } from "./tasks";
import {
  API_TEAM_MEMBER_PATH,
  API_TEAM_MEMBERS_PATH,
  API_TEAM_PATH,
  API_TEAMS_PATH,
  handleAddTeamMember,
  handleCreateTeam,
  handleListTeams,
  handleRemoveTeamMember,
  handleRenameTeam,
} from "./teams";
import {
  PRIVATE_ROUTE_HEADERS,
  STATIC_APP_SECURITY_HEADERS,
  setHeaders,
  unlistedRouteHeaders,
} from "./security-headers";
import {
  SHARE_LINK_DENIAL_HTML,
  SHARE_LINK_DENIAL_STATUS,
  respondPublicJourneyUnavailable,
  shareLinkUnavailableResponse,
} from "./share-link-denial";
import { updatesApi } from "./updates";
import { workflowRunsApi } from "./workflow-runs";
import { workflowsApi } from "./workflows";

/** Versioned API base; the `/api/v1/*` gate below covers every route mounted on it. */
const API_V1_BASE_PATH = "/api/v1";

/** Route classes whose Worker-generated errors use the JSON envelope. */
const PRIVATE_ROUTE_CLASSES = ["/api", "/mcp", "/.well-known", "/files"] as const;

function isPrivateRoutePath(path: string): boolean {
  return PRIVATE_ROUTE_CLASSES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

/** The unlisted client publication class `/p/*` (`B04-L1-08`). */
function isPublicJourneyPath(path: string): boolean {
  return path === PUBLIC_JOURNEY_BASE_PATH || path.startsWith(`${PUBLIC_JOURNEY_BASE_PATH}/`);
}

function routeHeaders(
  values: Readonly<Record<string, string>>,
): MiddlewareHandler<WorkerEnv> {
  return async (c, next) => {
    await next();
    setHeaders(c.res.headers, values);
  };
}

const app = new Hono<WorkerEnv>();

// Worker-first route classes; keep in sync with `assets.run_worker_first`.
// Every response in a private class carries a fresh `X-Request-Id`.
app.use("/api/*", assignRequestId, routeHeaders(PRIVATE_ROUTE_HEADERS));
app.use("/mcp/*", assignRequestId, routeHeaders(PRIVATE_ROUTE_HEADERS));
app.use("/.well-known/*", assignRequestId, routeHeaders(PRIVATE_ROUTE_HEADERS));
app.use("/files/*", assignRequestId, routeHeaders(PRIVATE_ROUTE_HEADERS));
// `/p/*` keeps a handler-set CSP (TASK-097, `B04-L1-08`) and gets a request id too.
app.use("/p/*", assignRequestId, unlistedRouteHeaders(shareLinkUnavailableResponse));

app.get(API_HEALTH_PATH, (c) => c.json(createHealthPayload(), 200));

// Better Auth (TASK-007): sign-in, sign-out, session and reset flows.
app.on(["GET", "POST"], "/api/auth/*", handleAuthRequest);

// GitHub webhooks (TASK-123 mount, TASK-128 handler), outside the member gate:
// a delivery is authenticated by its signature.
app.route(GITHUB_WEBHOOK_BASE_PATH, githubWebhookApp);

// Every versioned API route requires a session or a personal access token
// (TASK-123, only on routes its scopes open) plus an active D1 membership.
app.use("/api/v1/*", requireActiveMember);
// One body limit for every command below, uploads excepted (REPAIR-BODY-LIMIT).
app.use("/api/v1/*", limitCommandBody);
app.get(API_ME_PATH, handleMe);
app.post(API_FILES_PATH, handleCreateFile);
app.post(API_FILE_REVISIONS_PATH, handleReplaceFile);
app.delete(API_FILE_PATH, handleTombstoneFile);
// Projects (TASK-039): `summary` is registered before `:projectId`.
app.get(API_PROJECT_SUMMARY_PATH, handleProjectSummary);
app.get(API_PROJECTS_PATH, handleListProjects);
app.post(API_PROJECTS_PATH, handleCreateProject);
app.get(API_PROJECT_PATH, handleGetProject);
// Teams, member directory and invitation list (TASK-040).
app.get(API_TEAMS_PATH, handleListTeams);
app.post(API_TEAMS_PATH, handleCreateTeam);
app.patch(API_TEAM_PATH, handleRenameTeam);
app.post(API_TEAM_MEMBERS_PATH, handleAddTeamMember);
app.delete(API_TEAM_MEMBER_PATH, handleRemoveTeamMember);
app.get(API_MEMBERS_PATH, handleListMembers);
app.get(API_INVITATIONS_PATH, handleListInvitations);
// Member administration and project owner reassignment (TASK-051); one path
// segment deeper than the TASK-039 and TASK-040 routes, so none shadows them.
app.get(API_MEMBER_OWNED_PROJECTS_PATH, handleMemberOwnedProjects);
app.put(API_MEMBER_ROLE_PATH, handleChangeMemberRole);
app.post(API_MEMBER_SUSPEND_PATH, handleSuspendMember);
app.post(API_MEMBER_REINSTATE_PATH, handleReinstateMember);
app.post(API_MEMBER_REMOVE_PATH, handleRemoveMember);
app.put(API_PROJECT_OWNER_PATH, handleReassignProjectOwner);
// Batch 02 module sub-apps (TASK-057), mounted below the gate at `/api/v1`, so
// no module route can sit outside it; each API lane edits only its module.
app.route(API_V1_BASE_PATH, tasksApi);
app.route(API_V1_BASE_PATH, blockersApi);
app.route(API_V1_BASE_PATH, commentsApi);
app.route(API_V1_BASE_PATH, updatesApi);
app.route(API_V1_BASE_PATH, inboxApi);
// Batch 03 module sub-apps (TASK-078, `B03-L1-06`), mounted the same way.
app.route(API_V1_BASE_PATH, projectPlanApi);
app.route(API_V1_BASE_PATH, handoversApi);
app.route(API_V1_BASE_PATH, searchApi);
app.route(API_V1_BASE_PATH, coordinationApi);
app.route(API_V1_BASE_PATH, jobsApi);
// Batch 04 module sub-apps (TASK-097), mounted the same way.
app.route(API_V1_BASE_PATH, clientJourneyApi);
app.route(API_V1_BASE_PATH, clientSharingApi);
// Batch 05 module sub-apps (TASK-123), mounted the same way.
app.route(API_V1_BASE_PATH, integrationsApi);
app.route(API_V1_BASE_PATH, activityApi);
// Messages (TASK-112), mounted the same way.
app.route(API_V1_BASE_PATH, conversationsApi);

// Knowledge and process (TASK-137): one sub-app per file, each handler gated by
// its module in `module-gate.ts`. Later tasks add handlers in those files only.
app.route(API_V1_BASE_PATH, modulesApi);
app.route(API_V1_BASE_PATH, resourceScopesApi);
app.route(API_V1_BASE_PATH, documentsApi);
app.route(API_V1_BASE_PATH, workflowsApi);
app.route(API_V1_BASE_PATH, workflowRunsApi);
app.route(API_V1_BASE_PATH, clientsApi);
app.route(API_V1_BASE_PATH, requestsApi);
app.route(API_V1_BASE_PATH, savedViewsApi);
app.route(API_V1_BASE_PATH, exportsApi);

app.all("/api/*", (c) => apiError(c, "NOT_FOUND"));

// Remote MCP endpoint (TASK-123 gate and mount, TASK-125 handler): a token
// with an MCP transport scope, never a cookie.
app.use("/mcp/*", requireMcpToken);
app.route(MCP_BASE_PATH, mcpApp);
app.all("/mcp/*", (c) => apiError(c, "NOT_FOUND"));

// Includes `/.well-known/oauth-protected-resource`: absent metadata is a 404
// (RFC 9728) until TASK-014 publishes it; never the SPA `index.html`.
app.all("/.well-known/*", (c) => apiError(c, "NOT_FOUND"));

// Private file downloads (TASK-009): same member gate (no token scope opens
// them), then a
// D1 lookup of the allowed revision on every request; never a public R2 URL.
app.use("/files/*", requireActiveMember);
app.get(FILE_DOWNLOAD_PATH, handleDownloadLatestRevision);
app.get(FILE_REVISION_DOWNLOAD_PATH, handleDownloadPinnedRevision);
app.all("/files/*", (c) => apiError(c, "NOT_FOUND"));

// Public client journey (TASK-102 routes), outside the session gate; every
// other `/p/*` method, path or shape gets the byte-identical neutral denial.
app.route(PUBLIC_JOURNEY_BASE_PATH, publicJourneyApp);
app.all("/p/*", (c) => c.html(SHARE_LINK_DENIAL_HTML, SHARE_LINK_DENIAL_STATUS));

app.all("*", async (c) => {
  if (!c.env.ASSETS) {
    return c.text("Not Found", 404, STATIC_APP_SECURITY_HEADERS);
  }
  const assetResponse = await c.env.ASSETS.fetch(c.req.raw);
  const response = new Response(assetResponse.body, assetResponse);
  setHeaders(response.headers, STATIC_APP_SECURITY_HEADERS);
  return response;
});

// An unexpected handler error never leaks its text: private route classes get
// `503 TEMPORARILY_UNAVAILABLE` in the envelope (docs/spec/07); `/p/*` gets
// the neutral `503` page and logs a fixed label and the request id only.
app.onError((error, c) => {
  if (isPublicJourneyPath(c.req.path)) {
    return respondPublicJourneyUnavailable(c);
  }
  if (isPrivateRoutePath(c.req.path)) {
    logFailure(c, "unhandled worker error", error);
    return apiError(c, "TEMPORARILY_UNAVAILABLE");
  }
  console.error("unhandled worker error", error.message);
  return c.text("Internal Server Error", 500);
});

export default {
  fetch(request, env, ctx) {
    return app.fetch(request, env, ctx);
  },
  // Cron entry (`B03-L1-04`): the job bodies live in `worker/scheduled.ts`.
  scheduled(controller, env, ctx) {
    return runScheduled(controller, env, ctx);
  },
} satisfies ExportedHandler<Env>;
