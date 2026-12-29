import { Hono } from "hono";
import type { WorkerEnv } from "./auth";
import { unfinishedRoute } from "./module-gate";

// Saved view routes (TASK-137), mounted at `/api/v1` after the member gate. A
// view has the module of its surface, which the handler asks with `isModuleOn`;
// there is no fixed one. A route that still has `unfinishedRoute` answers the
// neutral `404`; its task replaces that handler here.

export const savedViewsApi = new Hono<WorkerEnv>();

export const SAVED_VIEWS_PATH = "/saved-views" as const;
export const SAVED_VIEW_PATH = "/saved-views/:viewId" as const;

savedViewsApi.get(SAVED_VIEWS_PATH, unfinishedRoute);
savedViewsApi.post(SAVED_VIEWS_PATH, unfinishedRoute);
savedViewsApi.patch(SAVED_VIEW_PATH, unfinishedRoute);
savedViewsApi.delete(SAVED_VIEW_PATH, unfinishedRoute);
