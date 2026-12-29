import { V1, route, type IsolationRoute } from "./isolation-routes-core";

// `worker/exports.ts` (`exportsApi`, TASK-137). It names no record; the rows
// are those of the list the caller sees.

export const EXPORTS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("POST", `${V1}/exports`, "collection", () => `${V1}/exports`, () => ({ surface: "projects", filters: {} })),
];
