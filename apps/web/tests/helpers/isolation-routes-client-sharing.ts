import type { IsolationRoute } from "./isolation-routes-core";

// `worker/client-sharing.ts` (`clientSharingApi`): no routes yet. TASK-097
// pre-mounts the empty sub-app; the task that registers a route there
// catalogues it here.

export const CLIENT_SHARING_ISOLATION_ROUTES: readonly IsolationRoute[] = [];
