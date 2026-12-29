import type { IsolationTargets } from "./isolation-fixture";
import { ISOLATION_ABSENT_PROCESS_TARGETS } from "./isolation-process-rows";
import { V1, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/modules.ts` (`modulesApi`, TASK-137). Only the `owner` reads and
// switches the settings.

/** A module id is no secret, so the targets hold none: known, or unknown for the absent ones. */
const moduleIdOf = (targets: IsolationTargets) =>
  targets.documentId === ISOLATION_ABSENT_PROCESS_TARGETS.documentId ? "iso_absent_module" : "knowledge";

export const MODULES_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/modules`, "collection", () => `${V1}/modules`),
  route("GET", `${V1}/settings/modules`, "org-directory", () => `${V1}/settings/modules`, undefined, { reader: "owner" }),
  // The fixture has every module on, so this is a real switch.
  route("PUT", `${V1}/settings/modules/:moduleId`, "org-directory", (t) => `${V1}/settings/modules/${moduleIdOf(t)}`, () => ({ enabled: false, ...version() }), { reader: "owner" }),
];
