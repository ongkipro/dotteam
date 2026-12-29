import type {
  ModuleRegistryResponse,
  ModuleRegistrySettingsResponse,
  ModuleRegistrySwitchResponse,
} from "@dotteam/shared/contracts/modules";
import { Hono, type Context } from "hono";
import { listEnabledModules, readModuleSettings } from "../src/lib/modules/module-registry";
import { switchModule, type SwitchModuleRefusal } from "../src/lib/modules/module-switch";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Module registry routes (`api.module-registry`, TASK-137, DEC-018), mounted at
// `/api/v1` after the member gate. They belong to no module and take a web
// session only.

export const modulesApi = new Hono<WorkerEnv>();

export const MODULES_PATH = "/modules" as const;
export const MODULE_SETTINGS_PATH = "/settings/modules" as const;
export const MODULE_SETTING_PATH = "/settings/modules/:moduleId" as const;

function refusalResponse(c: Context<WorkerEnv>, refusal: SwitchModuleRefusal): Response {
  switch (refusal.code) {
    case "VALIDATION_FAILED":
      return apiError(c, refusal.code, { fieldErrors: refusal.fieldErrors });
    case "IDEMPOTENCY_CONFLICT":
      return apiError(c, refusal.code, { reason: refusal.reason });
    default:
      return apiError(c, refusal.code);
  }
}

/** `GET /api/v1/modules`: the modules that are on, for every member. */
modulesApi.get(MODULES_PATH, async (c) => {
  const body: ModuleRegistryResponse = { ok: true, enabled: await listEnabledModules(c.env.DB) };
  return c.json(body, 200);
});

/** `GET /api/v1/settings/modules` (`owner`): state and version of every module. */
modulesApi.get(MODULE_SETTINGS_PATH, async (c) => {
  const modules = await readModuleSettings(c.env.DB, c.get("principal").user.id);
  if (modules === null) {
    return apiError(c, "FORBIDDEN");
  }
  const body: ModuleRegistrySettingsResponse = { ok: true, modules };
  return c.json(body, 200);
});

/** `PUT /api/v1/settings/modules/:moduleId` (`owner`) with `{ enabled, expectedVersion }`. */
modulesApi.put(MODULE_SETTING_PATH, async (c) => {
  const outcome = await switchModule(c.env.DB, {
    actorId: c.get("principal").user.id,
    transport: "web",
    moduleId: c.req.param("moduleId"),
    idempotencyKey: c.req.header("Idempotency-Key"),
    bodyText: await c.req.text(),
  });
  if (!outcome.ok) {
    return refusalResponse(c, outcome);
  }
  const body: ModuleRegistrySwitchResponse = outcome;
  return c.json(body, 200);
});
