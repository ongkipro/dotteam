// Shared module registry contract (`shared.knowledge-contracts`, TASK-195;
// DEC-018, DEC-032 (11), DEC-042 (3)): which optional modules are on, and the
// switch of the `owner`. A module that is off answers the neutral `404` on all
// its routes, for the `owner` too; switching changes no record.
import { z } from "zod";
import { expectedVersionSchema } from "./milestones";

/** Modules of Batch 06; a later batch adds its ids here and its rows to `workspace_module`. */
export const MODULE_REGISTRY_IDS = ["knowledge", "workflows", "clients", "requests"] as const;
export type ModuleRegistryId = (typeof MODULE_REGISTRY_IDS)[number];
/** Column rule of a module id: `a-z` and `_`. */
export const MODULE_REGISTRY_ID_MAX_LENGTH = 40;

export const moduleRegistryIdSchema = z.enum(MODULE_REGISTRY_IDS);

const versionSchema = z.number().int().min(1);

function hasDistinctItems(items: readonly string[]): boolean {
  return new Set(items).size === items.length;
}

/** `GET /api/v1/modules`: the modules that are on, for every active member. */
export const moduleRegistryResponseSchema = z.strictObject({
  ok: z.literal(true),
  enabled: z.array(moduleRegistryIdSchema).refine(hasDistinctItems, "A module is listed once."),
});
export type ModuleRegistryResponse = z.infer<typeof moduleRegistryResponseSchema>;

export const moduleRegistryEntrySchema = z.strictObject({
  id: moduleRegistryIdSchema,
  enabled: z.boolean(),
  version: versionSchema,
});
export type ModuleRegistryEntry = z.infer<typeof moduleRegistryEntrySchema>;

/** `GET /api/v1/settings/modules` (`owner` only): every module, on or off. */
export const moduleRegistrySettingsResponseSchema = z.strictObject({
  ok: z.literal(true),
  modules: z
    .array(moduleRegistryEntrySchema)
    .refine((modules) => hasDistinctItems(modules.map(({ id }) => id)), "A module is listed once."),
});
export type ModuleRegistrySettingsResponse = z.infer<typeof moduleRegistrySettingsResponseSchema>;

/** `PUT /api/v1/settings/modules/:moduleId` body (`owner` only, `Idempotency-Key` header). */
export const moduleRegistrySwitchRequestSchema = z.strictObject({
  enabled: z.boolean("Choose on or off."),
  expectedVersion: expectedVersionSchema,
});
export type ModuleRegistrySwitchRequest = z.output<typeof moduleRegistrySwitchRequestSchema>;

/** The module now, the version the command committed and its mutation id; `null` when the module was in that state already. */
export const moduleRegistrySwitchResponseSchema = z.strictObject({
  ok: z.literal(true),
  module: moduleRegistryEntrySchema,
  version: versionSchema,
  mutationId: z.string().min(1).nullable(),
});
export type ModuleRegistrySwitchResponse = z.infer<typeof moduleRegistrySwitchResponseSchema>;
