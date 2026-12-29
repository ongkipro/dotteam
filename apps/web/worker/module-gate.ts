import type { ModuleRegistryId } from "@dotteam/shared/contracts/modules";
import type { Context } from "hono";
import { isModuleOn } from "../src/lib/modules/module-registry";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Module gate (`api.module-registry`, TASK-137, DEC-018, `KP-R2`). The
// sub-apps of the optional modules share the base path `/api/v1` with every
// other one, so no sub-app calls `use()`: a wildcard there would run for all of
// them. Instead `withModule` wraps each handler. The member gate has answered
// `401`, `403` and `422` for a dry-run flag before; a module that is off comes
// next, before the shape of the request.

export type ModuleRouteHandler = (c: Context<WorkerEnv>) => Response | Promise<Response>;

interface RouteMark {
  moduleId: ModuleRegistryId;
  handler: ModuleRouteHandler;
}
const routeMarks = new WeakMap<object, RouteMark>();

/** Runs `handler` only while the module is on; otherwise the neutral `404`, for the `owner` too. */
export function withModule(moduleId: ModuleRegistryId, handler: ModuleRouteHandler): ModuleRouteHandler {
  const gated: ModuleRouteHandler = async (c) =>
    (await isModuleOn(c.env.DB, moduleId)) ? handler(c) : apiError(c, "NOT_FOUND");
  routeMarks.set(gated, { moduleId, handler });
  return gated;
}

/** The module a registered handler is gated by, `null` for one without a fixed module. */
export function moduleOfHandler(handler: object): ModuleRegistryId | null {
  return routeMarks.get(handler)?.moduleId ?? null;
}

/** The handler of a mounted route whose task has not landed: the neutral `404` for everybody. */
export const unfinishedRoute: ModuleRouteHandler = (c) => apiError(c, "NOT_FOUND");

/** Whether a registered handler is still `unfinishedRoute`, gated or not. */
export function isUnfinishedHandler(handler: object): boolean {
  return (routeMarks.get(handler)?.handler ?? handler) === unfinishedRoute;
}
