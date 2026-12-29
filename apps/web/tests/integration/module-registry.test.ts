import {
  MODULE_REGISTRY_IDS,
  moduleRegistryResponseSchema,
  moduleRegistrySettingsResponseSchema,
  moduleRegistrySwitchResponseSchema,
  type ModuleRegistryId,
} from "@dotteam/shared/contracts/modules";
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readModuleSettings } from "../../src/lib/modules/module-registry";
import { switchModule } from "../../src/lib/modules/module-switch";
import { apiError } from "../../worker/api-error";
import { requireActiveMember, type WorkerEnv } from "../../worker/auth";
import { isUnfinishedHandler, moduleOfHandler, unfinishedRoute, withModule } from "../../worker/module-gate";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import type { CoordinationApiMember } from "../helpers/coordination-fixture";
import { callWorker, everyRow } from "../helpers/integrations-security-fixture";
import { isolationRead, resetIsolationRows, setIsolationMemberStatus, setupIsolationFixture, type IsolationFixture } from "../helpers/isolation-fixture";

// TASK-137 module registry (`api.module-registry`, AC-01, AC-18, DEC-018,
// `KP-R2`): the gate of a module, the reads, and the switch of the `owner`.
// The fixture has all four modules on at version 1, with records in each.

let fixture: IsolationFixture;
beforeAll(async () => {
  fixture = await setupIsolationFixture();
}, 60_000);
beforeEach(() => resetIsolationRows(fixture));

interface SwitchOptions {
  key?: string | null;
  body?: unknown;
}
function put(member: CoordinationApiMember, moduleId: string, enabled: boolean, expectedVersion: number, options: SwitchOptions = {}): Promise<Response> {
  const { key = `module-${crypto.randomUUID()}`, body = { enabled, expectedVersion } } = options;
  return callWorker(`/api/v1/settings/modules/${moduleId}`, {
    method: "PUT",
    headers: {
      Cookie: member.cookie,
      Origin: AUTH_ORIGIN,
      "Content-Type": "application/json",
      ...(key === null ? {} : { "Idempotency-Key": key }),
    },
    body,
  });
}
async function switched(response: Response) {
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return moduleRegistrySwitchResponseSchema.parse(JSON.parse(text));
}
const enabledFor = async (member: CoordinationApiMember) => moduleRegistryResponseSchema.parse(await isolationRead(member, "/api/v1/modules")).enabled;
const everybody = () => [
  fixture.owner,
  fixture.deliveryDirector,
  fixture.designCto,
  fixture.deliveryStaff,
  fixture.designStaff,
  fixture.dualStaff,
  fixture.opsStaff,
];
const belowOwner = () => everybody().slice(1);

/** The refusal without its request id, which differs each time. */
async function refusal(response: Response): Promise<Record<string, unknown>> {
  const { requestId, ...rest } = await response.json<Record<string, unknown>>();
  expect(requestId).toEqual(expect.any(String));
  return { status: response.status, ...rest };
}
/** `send` must leave every row of every table as it was. */
async function changesNothing<Result>(send: () => Promise<Result>): Promise<Result> {
  const before = await everyRow();
  const result = await send();
  expect(await everyRow()).toEqual(before);
  return result;
}

describe("withModule", () => {
  /** One handler per module that answers 200, behind the gate the sub-apps use. */
  const app = new Hono<WorkerEnv>();
  for (const id of MODULE_REGISTRY_IDS) {
    app.get(`/${id}`, withModule(id, (c) => c.json({ id }, 200)));
  }
  // Behind the real member gate; the `owner` finds the module closed like everybody.
  const asOwner = new Hono<WorkerEnv>();
  asOwner.use(requireActiveMember);
  asOwner.route("/", app);
  const statuses = async () =>
    Object.fromEntries(await Promise.all(MODULE_REGISTRY_IDS.map(async (id) => [id, (await app.request(`/${id}`, {}, env)).status] as const)));
  const allOn = Object.fromEntries(MODULE_REGISTRY_IDS.map((id) => [id, 200]));

  it.each(MODULE_REGISTRY_IDS)("closes the routes of %s only, with the neutral 404", async (id) => {
    expect(await statuses()).toEqual(allOn);
    await switched(await put(fixture.owner, id, false, 1));
    expect(await statuses()).toEqual({ ...allOn, [id]: 404 });
    const owner = { headers: { Cookie: fixture.owner.cookie } };
    expect((await asOwner.request(`${AUTH_ORIGIN}/${id}`, owner, env)).status).toBe(404);
    const neutral = new Hono<WorkerEnv>().get("/x", (c) => apiError(c, "NOT_FOUND"));
    expect(await refusal(await app.request(`/${id}`, {}, env))).toEqual(await refusal(await neutral.request("/x", {}, env)));
    await switched(await put(fixture.owner, id, true, 2));
    expect(await statuses()).toEqual(allOn);
    expect((await asOwner.request(`${AUTH_ORIGIN}/${id}`, owner, env)).status).toBe(200);
  });

  it("does not run the handler of a module that is off, nor of one without a row", async () => {
    let runs = 0;
    const counted = new Hono<WorkerEnv>().get("/x", withModule("clients", (c) => c.json({ runs: ++runs }, 200)));
    await env.DB.prepare("UPDATE workspace_module SET enabled = 0 WHERE id = 'clients'").run();
    expect((await counted.request("/x", {}, env)).status).toBe(404);
    await env.DB.prepare("DELETE FROM workspace_module WHERE id = 'clients'").run();
    expect((await counted.request("/x", {}, env)).status).toBe(404);
    expect(runs).toBe(0);
  });

  it("marks what it wraps and nothing else", () => {
    const handler = withModule("requests", (c) => c.json({}, 200));
    expect([moduleOfHandler(handler), isUnfinishedHandler(handler)]).toEqual(["requests", false]);
    expect([moduleOfHandler(unfinishedRoute), isUnfinishedHandler(unfinishedRoute)]).toEqual([null, true]);
    expect(isUnfinishedHandler(withModule("requests", unfinishedRoute))).toBe(true);
  });
});

describe("reading", () => {
  it("tells every member which modules are on, and nothing about the others", async () => {
    await env.DB.prepare("UPDATE workspace_module SET enabled = 0 WHERE id IN ('workflows', 'clients')").run();
    for (const member of everybody()) {
      expect(await enabledFor(member), member.userId).toEqual(["knowledge", "requests"]);
    }
  });

  it("leaves out a stored module this version does not know", async () => {
    await env.DB.prepare("INSERT INTO workspace_module (id, enabled) VALUES ('finance', 1)").run();
    expect(await enabledFor(fixture.opsStaff)).toEqual([...MODULE_REGISTRY_IDS]);
    const { modules } = moduleRegistrySettingsResponseSchema.parse(await isolationRead(fixture.owner, "/api/v1/settings/modules"));
    expect(modules.map(({ id }) => id)).toEqual([...MODULE_REGISTRY_IDS]);
    await changesNothing(async () => expectApiError(await put(fixture.owner, "finance", false, 1), 404, "NOT_FOUND"));
  });

  it("gives the owner state and version of each module, and everybody else 403", async () => {
    await switched(await put(fixture.owner, "clients", false, 1));
    expect(await isolationRead(fixture.owner, "/api/v1/settings/modules")).toEqual({
      ok: true,
      modules: [
        { id: "knowledge", enabled: true, version: 1 },
        { id: "workflows", enabled: true, version: 1 },
        { id: "clients", enabled: false, version: 2 },
        { id: "requests", enabled: true, version: 1 },
      ],
    });
    for (const member of belowOwner()) {
      await expectApiError(await callWorker("/api/v1/settings/modules", { headers: { Cookie: member.cookie } }), 403, "FORBIDDEN");
    }
  });
});

describe("switching", () => {
  it("counts from the next request of every member, and off and on again leaves every record as it was", async () => {
    const LEDGER = ["workspace_module", "audit_event", "outbox_event", "mutation_receipt"];
    const records = async () => Object.fromEntries(Object.entries(await everyRow()).filter(([table]) => !LEDGER.includes(table)));
    const before = await records();
    expect(before.document).toHaveLength(2);
    for (const id of MODULE_REGISTRY_IDS) {
      const off = await switched(await put(fixture.owner, id, false, 1));
      expect(off).toEqual({ ok: true, module: { id, enabled: false, version: 2 }, version: 2, mutationId: expect.any(String) });
      for (const member of everybody()) {
        expect(await enabledFor(member), member.userId).toEqual(MODULE_REGISTRY_IDS.filter((other) => other !== id));
      }
      expect(await records()).toEqual(before);
      const on = await switched(await put(fixture.owner, id, true, 2));
      expect(on).toEqual({ ok: true, module: { id, enabled: true, version: 3 }, version: 3, mutationId: expect.any(String) });
      for (const member of everybody()) {
        expect(await enabledFor(member), member.userId).toEqual([...MODULE_REGISTRY_IDS]);
      }
    }
    expect(await records()).toEqual(before);
  });

  it("writes one audit row that names the module and its new state", async () => {
    for (const [enabled, version, action] of [[false, 1, "workspace_module.disabled"], [true, 2, "workspace_module.enabled"]] as const) {
      const { mutationId } = await switched(await put(fixture.owner, "requests", enabled, version));
      const { results } = await env.DB.prepare(
        `SELECT actor_id AS actor, transport, action, resource_type AS type, resource_id AS id, payload_json AS payload
         FROM audit_event WHERE mutation_id = ?`,
      ).bind(mutationId).all<{ payload: string }>();
      expect(results).toEqual([
        { actor: fixture.owner.userId, transport: "web", action, type: "workspace_module", id: "requests", payload: expect.any(String) },
      ]);
      expect(JSON.parse(results[0]!.payload)).toMatchObject({ changes: { enabled: enabled ? 1 : 0 } });
      expect(await env.DB.prepare("SELECT enabled, version, updated_by_user_id AS updatedBy FROM workspace_module WHERE id = 'requests'").first()).toEqual({
        enabled: enabled ? 1 : 0,
        version: version + 1,
        updatedBy: fixture.owner.userId,
      });
    }
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_event").first<{ n: number }>())?.n).toBe(2);
  });

  it("gives everybody below the owner the same 403 for a known and an unknown module", async () => {
    const answers = await changesNothing(async () => {
      const seen: Record<string, unknown>[] = [];
      for (const member of belowOwner()) {
        // A stale version and the present state are not told apart either.
        for (const [id, enabled, version] of [["knowledge", false, 1], ["knowledge", true, 1], ["knowledge", false, 9], ["no_such_module", false, 1], ["x".repeat(300), false, 1]] as const) {
          seen.push(await refusal(await put(member, id, enabled, version)));
        }
      }
      return seen;
    });
    expect(answers[0]).toMatchObject({ status: 403, error: "FORBIDDEN" });
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
  });

  it("is 404 for the owner when the module is unknown", async () => {
    await changesNothing(async () => {
      for (const id of ["no_such_module", "KNOWLEDGE", "constructor", "x".repeat(300)]) {
        await expectApiError(await put(fixture.owner, id, false, 1), 404, "NOT_FOUND");
      }
    });
  });

  it("is 422 for a wrong shape, before the module or the right is looked at", async () => {
    await changesNothing(async () => {
      for (const member of [fixture.owner, fixture.opsStaff]) {
        for (const id of ["knowledge", "no_such_module"]) {
          for (const body of [{}, { enabled: 1, expectedVersion: 1 }, { enabled: false }, { enabled: false, expectedVersion: 0 }, { enabled: false, expectedVersion: 1, extra: 1 }, "not json"]) {
            const answer = await refusal(await put(member, id, false, 1, { body }));
            expect(answer).toMatchObject({ status: 422, error: "VALIDATION_FAILED", fieldErrors: expect.any(Object) });
          }
          for (const key of [null, "two words"]) {
            const answer = await refusal(await put(member, id, false, 1, { key }));
            expect(answer).toMatchObject({ status: 422, fieldErrors: { idempotencyKey: [expect.any(String)] } });
          }
        }
      }
    });
  });

  it("is 409 for a stale version, also when the module is in the wanted state", async () => {
    await switched(await put(fixture.owner, "workflows", false, 1));
    await changesNothing(async () => {
      for (const enabled of [true, false]) {
        await expectApiError(await put(fixture.owner, "workflows", enabled, 1), 409, "VERSION_CONFLICT");
      }
    });
  });

  it("replays a used key, and is 409 for the key with another body or module", async () => {
    const key = "module-replay";
    const first = await switched(await put(fixture.owner, "knowledge", false, 1, { key }));
    await changesNothing(async () => {
      expect(await switched(await put(fixture.owner, "knowledge", false, 1, { key }))).toEqual(first);
      for (const [id, enabled, version] of [["knowledge", true, 1], ["knowledge", false, 2], ["knowledge", true, 2], ["clients", false, 1]] as const) {
        expect(await refusal(await put(fixture.owner, id, enabled, version, { key }))).toMatchObject({ status: 409, error: "IDEMPOTENCY_CONFLICT", reason: "PAYLOAD_MISMATCH" });
      }
    });
    // A replay after a later switch tells what it committed, and the module as it is now.
    await switched(await put(fixture.owner, "knowledge", true, 2));
    expect(await switched(await put(fixture.owner, "knowledge", false, 1, { key }))).toEqual({ ...first, module: { id: "knowledge", enabled: true, version: 3 } });
  });

  it("writes nothing when the module is in that state already", async () => {
    await changesNothing(async () => {
      expect(await switched(await put(fixture.owner, "clients", true, 1))).toEqual({
        ok: true,
        module: { id: "clients", enabled: true, version: 1 },
        version: 1,
        mutationId: null,
      });
    });
  });

  it("closes to an owner who was demoted, also for the replay of their own switch", async () => {
    const key = "module-demoted";
    await switched(await put(fixture.owner, "knowledge", false, 1, { key }));
    await env.DB.batch([
      env.DB.prepare("UPDATE member SET role = 'director' WHERE user_id = ?").bind(fixture.owner.userId),
    ]);
    try {
      await changesNothing(async () => {
        await expectApiError(await put(fixture.owner, "knowledge", false, 1, { key }), 403, "FORBIDDEN");
        await expectApiError(await put(fixture.owner, "knowledge", true, 2), 403, "FORBIDDEN");
        // The used key with another request is no 409 for them either, whatever the id.
        for (const id of ["knowledge", "no_such_module"]) {
          await expectApiError(await put(fixture.owner, id, true, 2, { key }), 403, "FORBIDDEN");
        }
        await expectApiError(await callWorker("/api/v1/settings/modules", { headers: { Cookie: fixture.owner.cookie } }), 403, "FORBIDDEN");
      });
    } finally {
      await env.DB.prepare("UPDATE member SET role = 'owner' WHERE user_id = ?").bind(fixture.owner.userId).run();
    }
  });

  it("is decided by the service too, whatever stands in front of it", async () => {
    const command = (actorId: string, moduleId: string, enabled: boolean) =>
      switchModule(env.DB, { actorId, transport: "cli", moduleId, idempotencyKey: crypto.randomUUID(), bodyText: JSON.stringify({ enabled, expectedVersion: 1 }) });
    await setIsolationMemberStatus(fixture.owner.userId, "suspended");
    try {
      await changesNothing(async () => {
        for (const actorId of [fixture.deliveryDirector.userId, fixture.owner.userId, "no-such-user"]) {
          for (const [id, enabled] of [["knowledge", false], ["knowledge", true], ["no_such_module", false]] as const) {
            expect(await command(actorId, id, enabled), `${actorId} ${id}`).toEqual({ ok: false, code: "FORBIDDEN" });
          }
        }
      });
    } finally {
      await setIsolationMemberStatus(fixture.owner.userId, "active");
    }
  });

  it("gives the settings to an active owner only, whatever stands in front of the read", async () => {
    const { userId } = fixture.owner;
    expect((await readModuleSettings(env.DB, userId))?.map(({ id }) => id)).toEqual([...MODULE_REGISTRY_IDS]);
    try {
      await setIsolationMemberStatus(userId, "suspended");
      expect(await readModuleSettings(env.DB, userId)).toBeNull();
    } finally {
      // The reset between tests puts back every member but the owner.
      await setIsolationMemberStatus(userId, "active");
    }
  });

  /**
   * D1 for one command that runs `hook` right before the write. Four batches
   * make a switch: the owner, the guard's state, the module, the write.
   */
  function withHookBeforeWrite(hook: () => Promise<unknown>): D1Database {
    let batches = 0;
    return new Proxy(env.DB, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        if (property !== "batch") return (value as (...args: unknown[]) => unknown).bind(target);
        return async (statements: D1PreparedStatement[]) => {
          batches += 1;
          if (batches === 4) await hook();
          return target.batch(statements);
        };
      },
    });
  }
  const switchOff = (d1: D1Database, moduleId: ModuleRegistryId) =>
    switchModule(d1, {
      actorId: fixture.owner.userId,
      transport: "web",
      moduleId,
      idempotencyKey: crypto.randomUUID(),
      bodyText: JSON.stringify({ enabled: false, expectedVersion: 1 }),
    });

  it("lets one of two switches at once win; the other is 409 and writes nothing", async () => {
    // Each write waits until the other command is about to write too, so both have read version 1.
    let waiting = 0;
    let release: () => void = () => undefined;
    const both = new Promise<void>((resolve) => {
      release = resolve;
    });
    const meet = () => {
      waiting += 1;
      if (waiting === 2) release();
      return both;
    };
    const outcomes = await Promise.all([switchOff(withHookBeforeWrite(meet), "clients"), switchOff(withHookBeforeWrite(meet), "clients")]);
    expect(waiting).toBe(2);
    expect(outcomes.map((outcome) => (outcome.ok ? "ok" : outcome.code)).sort()).toEqual(["VERSION_CONFLICT", "ok"]);
    expect(await env.DB.prepare("SELECT enabled, version FROM workspace_module WHERE id = 'clients'").first()).toEqual({ enabled: 0, version: 2 });
    for (const table of ["audit_event", "outbox_event", "mutation_receipt"]) {
      expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n, table).toBe(1);
    }
  });

  it.each([
    ["demoted", "director", "active"],
    ["suspended", "owner", "suspended"],
  ])("writes nothing for an owner who is %s while the switch is under way", async (_, role, status) => {
    const become = (newRole: string, newStatus: string) =>
      env.DB.prepare("UPDATE member SET role = ?, status = ? WHERE user_id = ?").bind(newRole, newStatus, fixture.owner.userId).run();
    let changed = 0;
    try {
      const before = await everyRow();
      const outcome = await switchOff(
        withHookBeforeWrite(() => {
          changed += 1;
          return become(role, status);
        }),
        "requests",
      );
      expect([changed, outcome]).toEqual([1, { ok: false, code: "FORBIDDEN" }]);
      await become("owner", "active");
      expect(await everyRow()).toEqual(before);
    } finally {
      await become("owner", "active");
    }
  });
});
