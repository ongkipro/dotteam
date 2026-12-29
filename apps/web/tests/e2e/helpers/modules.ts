import {
  MODULE_REGISTRY_IDS,
  moduleRegistrySettingsResponseSchema,
  type ModuleRegistryId,
} from "@dotteam/shared/contracts/modules";
import { expect, type APIRequestContext } from "@playwright/test";
import { commandHeaders } from "../member-admin-fixture";
import { openPersonaApi, OWNER_PERSONA } from "./session-personas";

// The optional modules of the shared e2e server (TASK-202), switched by the
// `owner` over the real route. A spec says which ones it needs and puts back
// what it found, so no spec depends on another one's choice.

export const ALL_MODULES: readonly ModuleRegistryId[] = MODULE_REGISTRY_IDS;

async function switchTo(owner: APIRequestContext, enabled: readonly ModuleRegistryId[]): Promise<ModuleRegistryId[]> {
  const response = await owner.get("/api/v1/settings/modules");
  expect(response.status()).toBe(200);
  const { modules } = moduleRegistrySettingsResponseSchema.parse(await response.json());
  for (const { id, enabled: isOn, version } of modules) {
    if (isOn === enabled.includes(id)) continue;
    const switched = await owner.put(`/api/v1/settings/modules/${id}`, {
      headers: commandHeaders(),
      data: { enabled: !isOn, expectedVersion: version },
    });
    expect(switched.status(), `switch ${id}`).toBe(200);
  }
  return modules.filter((module) => module.enabled).map(({ id }) => id);
}

/** Turns exactly these modules on, and returns those that were on before. */
export async function setModules(enabled: readonly ModuleRegistryId[]): Promise<ModuleRegistryId[]> {
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    return await switchTo(owner, enabled);
  } finally {
    await owner.dispose();
  }
}

/** Runs `check` with exactly these modules on, then puts the earlier state back. */
export async function withModules(enabled: readonly ModuleRegistryId[], check: () => Promise<void>): Promise<void> {
  const before = await setModules(enabled);
  try {
    await check();
  } finally {
    await setModules(before);
  }
}
