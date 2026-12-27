import type { IsolationRoute } from "./isolation-routes-core";

// `worker/activity.ts` (`activityApi`): mounted without a route by TASK-123.
// TASK-124 adds its routes here with their handlers.

export const ACTIVITY_ISOLATION_ROUTES: readonly IsolationRoute[] = [];
