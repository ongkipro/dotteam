import type { CoordinationApiMember } from "./coordination-fixture";
import { isolationApi, type IsolationTargets } from "./isolation-fixture";
import { ACTIVITY_ISOLATION_ROUTES } from "./isolation-routes-activity";
import { BLOCKERS_ISOLATION_ROUTES } from "./isolation-routes-blockers";
import { CLIENT_JOURNEY_ISOLATION_ROUTES } from "./isolation-routes-client-journey";
import { CLIENT_SHARING_ISOLATION_ROUTES } from "./isolation-routes-client-sharing";
import { CLIENTS_ISOLATION_ROUTES } from "./isolation-routes-clients";
import { COMMENTS_ISOLATION_ROUTES } from "./isolation-routes-comments";
import { CONVERSATIONS_ISOLATION_ROUTES } from "./isolation-routes-conversations";
import { COORDINATION_ISOLATION_ROUTES } from "./isolation-routes-coordination";
import type { IsolationRoute } from "./isolation-routes-core";
import { DOCUMENTS_ISOLATION_ROUTES } from "./isolation-routes-documents";
import { EXPORTS_ISOLATION_ROUTES } from "./isolation-routes-exports";
import { HANDOVERS_ISOLATION_ROUTES } from "./isolation-routes-handovers";
import { INBOX_ISOLATION_ROUTES } from "./isolation-routes-inbox";
import { INDEX_ISOLATION_ROUTES } from "./isolation-routes-index";
import { INTEGRATIONS_ISOLATION_ROUTES } from "./isolation-routes-integrations";
import { JOBS_ISOLATION_ROUTES } from "./isolation-routes-jobs";
import { MODULES_ISOLATION_ROUTES } from "./isolation-routes-modules";
import { PROJECT_PLAN_ISOLATION_ROUTES } from "./isolation-routes-project-plan";
import { REQUESTS_ISOLATION_ROUTES } from "./isolation-routes-requests";
import { RESOURCE_SCOPES_ISOLATION_ROUTES } from "./isolation-routes-resource-scopes";
import { SAVED_VIEWS_ISOLATION_ROUTES } from "./isolation-routes-saved-views";
import { SEARCH_ISOLATION_ROUTES } from "./isolation-routes-search";
import { TASKS_ISOLATION_ROUTES } from "./isolation-routes-tasks";
import { UPDATES_ISOLATION_ROUTES } from "./isolation-routes-updates";
import { WORKFLOW_RUNS_ISOLATION_ROUTES } from "./isolation-routes-workflow-runs";
import { WORKFLOWS_ISOLATION_ROUTES } from "./isolation-routes-workflows";

export type { IsolationRoute, IsolationRouteKind } from "./isolation-routes-core";

// TASK-087 catalogue of every Worker route (`worker/index.ts` plus the
// module sub-apps mounted at `/api/v1`), joined from one
// `isolation-routes-<module>.ts` file per module (TASK-097).
// `cross-team-isolation-routes.test.ts` pins each module's entries to that
// module's registered routes and the union to every registered route, so a
// new route fails the suite until it is classified in its module file. The
// public `/p` routes are outside this catalogue (`public-journey-*`,
// `client-leakage-*`).

/**
 * Catalogue entries by the name `worker/index.ts` mounts them under: `index`
 * for its own registrations, otherwise the sub-app passed to
 * `app.route(API_V1_BASE_PATH, <name>)`.
 */
export const ISOLATION_ROUTES_BY_MODULE = {
  index: INDEX_ISOLATION_ROUTES,
  tasksApi: TASKS_ISOLATION_ROUTES,
  blockersApi: BLOCKERS_ISOLATION_ROUTES,
  commentsApi: COMMENTS_ISOLATION_ROUTES,
  updatesApi: UPDATES_ISOLATION_ROUTES,
  inboxApi: INBOX_ISOLATION_ROUTES,
  projectPlanApi: PROJECT_PLAN_ISOLATION_ROUTES,
  handoversApi: HANDOVERS_ISOLATION_ROUTES,
  searchApi: SEARCH_ISOLATION_ROUTES,
  coordinationApi: COORDINATION_ISOLATION_ROUTES,
  jobsApi: JOBS_ISOLATION_ROUTES,
  clientJourneyApi: CLIENT_JOURNEY_ISOLATION_ROUTES,
  clientSharingApi: CLIENT_SHARING_ISOLATION_ROUTES,
  integrationsApi: INTEGRATIONS_ISOLATION_ROUTES,
  activityApi: ACTIVITY_ISOLATION_ROUTES,
  conversationsApi: CONVERSATIONS_ISOLATION_ROUTES,
  modulesApi: MODULES_ISOLATION_ROUTES,
  resourceScopesApi: RESOURCE_SCOPES_ISOLATION_ROUTES,
  documentsApi: DOCUMENTS_ISOLATION_ROUTES,
  workflowsApi: WORKFLOWS_ISOLATION_ROUTES,
  workflowRunsApi: WORKFLOW_RUNS_ISOLATION_ROUTES,
  clientsApi: CLIENTS_ISOLATION_ROUTES,
  requestsApi: REQUESTS_ISOLATION_ROUTES,
  savedViewsApi: SAVED_VIEWS_ISOLATION_ROUTES,
  exportsApi: EXPORTS_ISOLATION_ROUTES,
} as const satisfies Readonly<Record<string, readonly IsolationRoute[]>>;

export type IsolationRouteModule = keyof typeof ISOLATION_ROUTES_BY_MODULE;

export const ISOLATION_ROUTES: readonly IsolationRoute[] = Object.values(ISOLATION_ROUTES_BY_MODULE).flat();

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
