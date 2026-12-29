import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/saved-views.ts` (`savedViewsApi`, TASK-137). A view belongs to one
// person; the fixture gives one to Dual Staff and one to Design Staff.

export const SAVED_VIEWS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/saved-views`, "collection", () => `${V1}/saved-views?surface=projects`),
  route("POST", `${V1}/saved-views`, "collection", () => `${V1}/saved-views`, () => ({ surface: "projects", name: "Isolation new view", filters: {} })),
  route("PATCH", `${V1}/saved-views/:viewId`, "restricted-detail", (t) => `${V1}/saved-views/${enc(t.viewId)}`, () => ({ surface: "projects", name: "Isolation renamed", ...version() })),
  route("DELETE", `${V1}/saved-views/:viewId`, "restricted-detail", (t) => `${V1}/saved-views/${enc(t.viewId)}`, version),
];
