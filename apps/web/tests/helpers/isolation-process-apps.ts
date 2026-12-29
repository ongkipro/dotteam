import { clientsApi } from "../../worker/clients";
import { documentsApi } from "../../worker/documents";
import { exportsApi } from "../../worker/exports";
import { isUnfinishedHandler } from "../../worker/module-gate";
import { modulesApi } from "../../worker/modules";
import { requestsApi } from "../../worker/requests";
import { resourceScopesApi } from "../../worker/resource-scopes";
import { savedViewsApi } from "../../worker/saved-views";
import { workflowRunsApi } from "../../worker/workflow-runs";
import { workflowsApi } from "../../worker/workflows";

/** The nine sub-apps of TASK-137 by the name `worker/index.ts` mounts them under. */
export const PROCESS_SUB_APPS = {
  modulesApi,
  resourceScopesApi,
  documentsApi,
  workflowsApi,
  workflowRunsApi,
  clientsApi,
  requestsApi,
  savedViewsApi,
  exportsApi,
} as const;

export const PROCESS_ROUTES = Object.values(PROCESS_SUB_APPS).flatMap(({ routes }) =>
  routes.map(({ method, path, handler }) => ({ key: `${method} /api/v1${path}`, handler: handler as object })),
);

/** `METHOD /pattern` of every mounted route whose handler is still `unfinishedRoute`, read from the code. */
export const UNFINISHED_ROUTES: ReadonlySet<string> = new Set(
  PROCESS_ROUTES.filter(({ handler }) => isUnfinishedHandler(handler)).map(({ key }) => key),
);
