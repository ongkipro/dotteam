import { V1, route, type IsolationRoute } from "./isolation-routes-core";

// `worker/search.ts` (`searchApi`): the TASK-087 isolation catalogue entries
// of this module (split per module by TASK-097).

export const SEARCH_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/search`, "collection", () => `${V1}/search?q=orbit`),
];
