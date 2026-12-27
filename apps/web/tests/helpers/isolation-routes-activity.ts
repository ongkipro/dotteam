import { V1, route, type IsolationRoute } from "./isolation-routes-core";

// `worker/activity.ts` (`activityApi`, TASK-124): no id in the path. Staff get
// 403; the rows each leader sees are asserted in `activity-api.test.ts`.

export const ACTIVITY_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/activity`, "collection", () => `${V1}/activity`),
];
