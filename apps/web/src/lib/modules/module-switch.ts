import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  moduleRegistryIdSchema,
  moduleRegistrySwitchRequestSchema,
  type ModuleRegistryEntry,
} from "@dotteam/shared/contracts/modules";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import { prepareGuardedMutation, type GuardedMutationFailure } from "../guarded-mutation";
import { parseCommandRequest } from "../updates/update-request";
import { readModuleSettings } from "./module-registry";

// The module switch (TASK-137, `api.module-registry`, `KP-R2`): one audited
// guarded update of one `workspace_module` row by an active `owner`. It
// touches no record of the module, so off and on again loses nothing.

export const MODULE_OPERATIONS = {
  enabled: "workspace_module.enabled",
  disabled: "workspace_module.disabled",
} as const;

export interface SwitchModuleCommand {
  actorId: string;
  transport: MutationTransport;
  /** The module id of the path. */
  moduleId: string;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

export type SwitchModuleRefusal =
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "IDEMPOTENCY_CONFLICT"; reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED" };

/** `mutationId` is `null` when the module was in that state already. */
export type SwitchModuleOutcome =
  | { ok: true; module: ModuleRegistryEntry; version: number; mutationId: string | null }
  | SwitchModuleRefusal;

const FORBIDDEN: SwitchModuleRefusal = { ok: false, code: "FORBIDDEN" };

function refusalOf(failure: GuardedMutationFailure): SwitchModuleRefusal {
  switch (failure.code) {
    case "FORBIDDEN":
    case "NOT_FOUND":
    case "VERSION_CONFLICT":
      return { ok: false, code: failure.code };
    case "IDEMPOTENCY_CONFLICT":
      return {
        ok: false,
        code: failure.code,
        reason: failure.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
      };
    case "PRECONDITION_FAILED":
      if (failure.condition === "actor_is_owner") {
        return FORBIDDEN;
      }
      break;
    case "VALIDATION_FAILED":
      break;
  }
  throw new Error(`module switch got an unexpected refusal: ${failure.code}`);
}

/**
 * `PUT /api/v1/settings/modules/:moduleId`. Everybody but the `owner` gets the
 * same refusal for every id, known or not. Asking for the present state passes
 * the receipt and the version like any switch, then writes nothing.
 */
export async function switchModule(d1: D1Database, command: SwitchModuleCommand): Promise<SwitchModuleOutcome> {
  const parsed = parseCommandRequest(command, moduleRegistrySwitchRequestSchema);
  if (!parsed.ok) {
    return { ok: false, code: "VALIDATION_FAILED", fieldErrors: parsed.fieldErrors };
  }
  const { actorId, transport } = command;
  const { enabled, expectedVersion } = parsed.request;
  // Before the guard, which would answer a used key first (`KP-R2`, step 4 before 6).
  if ((await readModuleSettings(d1, actorId)) === null) {
    return FORBIDDEN;
  }
  const moduleId = moduleRegistryIdSchema.safeParse(command.moduleId);
  if (!moduleId.success) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const prepared = await prepareGuardedMutation(d1, {
    actorId,
    transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: enabled ? MODULE_OPERATIONS.enabled : MODULE_OPERATIONS.disabled,
    resourceTable: "workspace_module",
    resourceId: moduleId.data,
    expectedVersion,
    changes: { enabled: enabled ? 1 : 0 },
    rootConditions: [{ kind: "actor_is_owner" }],
    requestPayload: parsed.request,
  });

  const moduleNow = async (): Promise<ModuleRegistryEntry | null | undefined> => {
    const modules = await readModuleSettings(d1, actorId);
    return modules === null ? null : modules.find(({ id }) => id === moduleId.data);
  };
  if (prepared.status === "ready") {
    const current = await moduleNow();
    if (current === null) {
      return FORBIDDEN;
    }
    // Any other version, and a missing row, is left to the guard.
    if (current?.version === expectedVersion && current.enabled === enabled) {
      return { ok: true, module: current, version: current.version, mutationId: null };
    }
  }
  const result = prepared.status === "resolved" ? prepared.result : await prepared.commit();
  if (!result.ok) {
    return refusalOf(result);
  }
  const switched = await moduleNow();
  if (switched === null) {
    return FORBIDDEN;
  }
  if (switched === undefined) {
    throw new Error("switched module not found");
  }
  return { ok: true, module: switched, version: result.result.version, mutationId: result.result.mutationId };
}
