import type { IsolationRoute } from "./isolation-routes-core";

// `worker/integrations.ts` (`integrationsApi`): mounted without a route by TASK-123.
// TASK-124 adds its routes here with their handlers.

export const INTEGRATIONS_ISOLATION_ROUTES: readonly IsolationRoute[] = [];
