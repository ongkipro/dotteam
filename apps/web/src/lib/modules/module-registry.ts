import {
  MODULE_REGISTRY_IDS,
  type ModuleRegistryEntry,
  type ModuleRegistryId,
} from "@dotteam/shared/contracts/modules";

// Module registry reads (TASK-137, `api.module-registry`, DEC-018, DEC-032
// (11)). Every call asks D1, so a switch counts from the next request of every
// member. A stored id this version does not know is left out.

interface ModuleRow {
  id: string;
  enabled: number;
  version: number;
}

function knownModules(rows: readonly ModuleRow[]): ModuleRegistryEntry[] {
  return MODULE_REGISTRY_IDS.flatMap((id) => {
    const row = rows.find((candidate) => candidate.id === id);
    return row === undefined ? [] : [{ id, enabled: row.enabled === 1, version: row.version }];
  });
}

/** Whether `moduleId` is on now; a module without a row is off. */
export async function isModuleOn(d1: D1Database, moduleId: ModuleRegistryId): Promise<boolean> {
  const row = await d1
    .prepare(`SELECT 1 AS "found" FROM "workspace_module" WHERE "id" = ? AND "enabled" = 1`)
    .bind(moduleId)
    .first();
  return row !== null;
}

/** The modules that are on, in registry order. */
export async function listEnabledModules(d1: D1Database): Promise<ModuleRegistryId[]> {
  const { results } = await d1
    .prepare(`SELECT "id", "enabled", "version" FROM "workspace_module" WHERE "enabled" = 1`)
    .all<ModuleRow>();
  return knownModules(results).map(({ id }) => id);
}

/** Every module with its state and version for an active `owner`, `null` for anybody else. */
export async function readModuleSettings(d1: D1Database, actorId: string): Promise<ModuleRegistryEntry[] | null> {
  const [owner, modules] = await d1.batch([
    d1
      .prepare(`SELECT 1 FROM "member" WHERE "user_id" = ? AND "role" = 'owner' AND "status" = 'active'`)
      .bind(actorId),
    d1.prepare(`SELECT "id", "enabled", "version" FROM "workspace_module"`),
  ]);
  return owner?.results.length === 1 ? knownModules((modules?.results ?? []) as ModuleRow[]) : null;
}
