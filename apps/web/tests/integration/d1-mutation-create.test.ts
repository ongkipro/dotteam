import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_CHILD_STATEMENTS } from "../../src/db/guarded-columns";
import {
  buildGuardedCreateBatch,
  executeGuardedMutationBatch,
  isUuidShaped,
} from "../../src/db/guarded-mutation-batch";
import {
  prepareGuardedCreate,
  runGuardedCreate,
  type GuardedCreateCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import { resetDomainTables } from "../helpers/db-domain-reset";
import {
  readMutationLedgerCounts,
  seedActor,
  seedTeam,
  seedUser,
  setActorMemberRole,
  setActorMemberStatus,
} from "../helpers/db-mutation-fixture";

// TASK-036 guarded create: root row at version 1 with the stamp only for an
// active-member actor and an unused key, then gated children, audit, receipt
// and outbox in one batch.

const ACTOR = "actor-alpha";
const OWNER_ACTOR = "actor-owner";
const OTHER_USER = "user-bravo";
const NO_LEDGER = { mutationReceipts: 0, auditEvents: 0, outboxEvents: 0 };
const ONE_LEDGER = { mutationReceipts: 1, auditEvents: 1, outboxEvents: 1 };

function projectCommand(
  overrides: Partial<GuardedCreateCommand<"project">> = {},
): GuardedCreateCommand<"project"> {
  return {
    actorId: ACTOR,
    transport: "web",
    idempotencyKey: "create-1",
    operation: "project.created",
    resourceTable: "project",
    values: {
      name: "Synthetic Launch",
      name_normalized: "synthetic launch",
      brief: "Synthetic brief",
      owner_user_id: ACTOR,
      start_date: "2026-03-01",
      target_date: "2026-06-30",
    },
    children: [
      { kind: "insert", table: "project_team", values: { team_id: "team-1" } },
      { kind: "insert", table: "project_team", values: { team_id: "team-2" } },
    ],
    ...overrides,
  };
}

function expectSuccess(result: GuardedMutationResult) {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result)}`);
  }
  return result;
}

function expectReady(prepared: PreparedGuardedMutation) {
  if (prepared.status !== "ready") {
    throw new Error(`expected a ready create, got ${JSON.stringify(prepared.result)}`);
  }
  return prepared.commit;
}

async function countRows(table: "project" | "project_team" | "team"): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table}`).first<{ total: number }>();
  return row?.total ?? 0;
}

async function readProjectAttribution(
  id: string,
): Promise<{ owner_user_id: string; created_by_user_id: string; requires_owner_approval: number } | null> {
  return env.DB.prepare(
    "SELECT owner_user_id, created_by_user_id, requires_owner_approval FROM project WHERE id = ?",
  )
    .bind(id)
    .first();
}

beforeEach(async () => {
  await resetDomainTables();
  await seedActor(ACTOR);
  await seedActor(OWNER_ACTOR, "active", "owner");
  await seedUser(OTHER_USER);
  await seedTeam("team-1", "Alpha Team");
  await seedTeam("team-2", "Beta Team");
});

describe("guarded create success", () => {
  it("inserts the root at version 1 with the stamp, its children, and one audit, receipt and outbox row", async () => {
    const created = expectSuccess(await runGuardedCreate(env.DB, projectCommand()));

    expect(created.replayed).toBe(false);
    expect(created.result).toEqual({
      mutationId: expect.any(String),
      resourceType: "project",
      resourceId: expect.any(String),
      version: 1,
    });
    expect(isUuidShaped(created.result.resourceId)).toBe(true);
    const { mutationId, resourceId } = created.result;

    const project = await env.DB.prepare(
      "SELECT name, brief, owner_user_id, created_by_user_id, lifecycle, needs_owner, start_date, target_date, version, last_mutation_id FROM project WHERE id = ?",
    )
      .bind(resourceId)
      .first();
    expect(project).toEqual({
      name: "Synthetic Launch",
      brief: "Synthetic brief",
      owner_user_id: ACTOR,
      created_by_user_id: ACTOR,
      lifecycle: "draft",
      needs_owner: 0,
      start_date: "2026-03-01",
      target_date: "2026-06-30",
      version: 1,
      last_mutation_id: mutationId,
    });
    const teams = await env.DB.prepare("SELECT team_id FROM project_team WHERE project_id = ? ORDER BY team_id")
      .bind(resourceId)
      .all();
    expect(teams.results).toEqual([{ team_id: "team-1" }, { team_id: "team-2" }]);
    expect(await readMutationLedgerCounts()).toEqual(ONE_LEDGER);

    const audit = await env.DB.prepare(
      "SELECT action, resource_type, resource_id, resource_version, payload_json FROM audit_event WHERE mutation_id = ?",
    )
      .bind(mutationId)
      .first<{ payload_json: string } & Record<string, unknown>>();
    expect(audit).toMatchObject({
      action: "project.created",
      resource_type: "project",
      resource_id: resourceId,
      resource_version: 1,
    });
    expect(JSON.parse(audit?.payload_json ?? "null")).toMatchObject({
      values: { name: "Synthetic Launch" },
      children: [{ values: { team_id: "team-1" } }, { values: { team_id: "team-2" } }],
    });
    const outbox = await env.DB.prepare(
      "SELECT event_type, resource_id, resource_version FROM outbox_event WHERE mutation_id = ?",
    )
      .bind(mutationId)
      .first();
    expect(outbox).toEqual({ event_type: "project.created", resource_id: resourceId, resource_version: 1 });
  });

  it("creates a team without children", async () => {
    const created = expectSuccess(
      await runGuardedCreate(env.DB, {
        actorId: ACTOR,
        transport: "cli",
        idempotencyKey: "team-create",
        operation: "team.created",
        resourceTable: "team",
        values: { name: "Gamma Team", name_normalized: "gamma team" },
      }),
    );

    const team = await env.DB.prepare("SELECT name, version, last_mutation_id FROM team WHERE id = ?")
      .bind(created.result.resourceId)
      .first();
    expect(team).toEqual({ name: "Gamma Team", version: 1, last_mutation_id: created.result.mutationId });
    expect(await readMutationLedgerCounts()).toEqual(ONE_LEDGER);
  });
});

describe("guarded create creator binding", () => {
  it("binds created_by_user_id to the actor, independent of the accountable owner", async () => {
    const created = expectSuccess(
      await runGuardedCreate(
        env.DB,
        projectCommand({ values: { ...projectCommand().values, owner_user_id: OTHER_USER } }),
      ),
    );

    expect(await readProjectAttribution(created.result.resourceId)).toEqual({
      owner_user_id: OTHER_USER,
      created_by_user_id: ACTOR,
      requires_owner_approval: 0,
    });
    const audit = await env.DB.prepare("SELECT actor_id FROM audit_event WHERE mutation_id = ?")
      .bind(created.result.mutationId)
      .first();
    expect(audit).toEqual({ actor_id: ACTOR });
  });

  it("rejects a caller-supplied created_by_user_id instead of spoofing the creator", async () => {
    const result = await runGuardedCreate(
      env.DB,
      projectCommand({
        values: { ...projectCommand().values, created_by_user_id: OTHER_USER } as never,
      }),
    );

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "values.created_by_user_id", message: expect.any(String) }],
    });
    expect(await countRows("project")).toBe(0);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });
});

describe("guarded create owner-only requires_owner_approval", () => {
  const approvalValues = { ...projectCommand().values, requires_owner_approval: 1 };

  it("lets an active owner create a project that requires owner approval", async () => {
    const created = expectSuccess(
      await runGuardedCreate(env.DB, projectCommand({ actorId: OWNER_ACTOR, values: approvalValues })),
    );

    expect(await readProjectAttribution(created.result.resourceId)).toEqual({
      owner_user_id: ACTOR,
      created_by_user_id: OWNER_ACTOR,
      requires_owner_approval: 1,
    });
  });

  it("lets a non-owner create with requires_owner_approval 0", async () => {
    const created = expectSuccess(
      await runGuardedCreate(
        env.DB,
        projectCommand({ values: { ...projectCommand().values, requires_owner_approval: 0 } }),
      ),
    );

    expect(await readProjectAttribution(created.result.resourceId)).toMatchObject({
      requires_owner_approval: 0,
    });
  });

  it("returns FORBIDDEN for a non-owner setting requires_owner_approval 1 and writes nothing", async () => {
    expect(await runGuardedCreate(env.DB, projectCommand({ values: approvalValues }))).toEqual({
      ok: false,
      code: "FORBIDDEN",
    });
    expect(await countRows("project")).toBe(0);
    expect(await countRows("project_team")).toBe(0);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });

  it("rejects in SQL when the owner is demoted after the pre-check", async () => {
    const commit = expectReady(
      await prepareGuardedCreate(env.DB, projectCommand({ actorId: OWNER_ACTOR, values: approvalValues })),
    );
    await setActorMemberRole(OWNER_ACTOR, "director");

    expect(await commit()).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await countRows("project")).toBe(0);
    expect(await countRows("project_team")).toBe(0);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });

  it("writes nothing when a non-owner batch sets the flag, without the orchestration pre-check", async () => {
    const plan = buildGuardedCreateBatch(env.DB, {
      mutationId: crypto.randomUUID(),
      actorId: ACTOR,
      transport: "web",
      idempotencyKey: "direct-create",
      operation: "project.created",
      payloadDigest: "digest",
      resourceTable: "project",
      resourceId: "project-direct",
      values: approvalValues,
      auditPayloadJson: "{}",
      outboxPayloadJson: "{}",
    });

    expect(await executeGuardedMutationBatch(env.DB, plan)).toEqual({
      applied: false,
      reason: "guard_rejected",
    });
    expect(await countRows("project")).toBe(0);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });
});

describe("guarded create idempotency", () => {
  it("replays the same key and payload without a second row", async () => {
    const first = expectSuccess(await runGuardedCreate(env.DB, projectCommand()));

    const replay = await runGuardedCreate(env.DB, projectCommand());

    expect(replay).toEqual({ ok: true, replayed: true, result: first.result });
    expect(await countRows("project")).toBe(1);
    expect(await countRows("project_team")).toBe(2);
    expect(await readMutationLedgerCounts()).toEqual(ONE_LEDGER);
  });

  it("returns IDEMPOTENCY_CONFLICT for the same key with other values or children", async () => {
    expectSuccess(await runGuardedCreate(env.DB, projectCommand()));

    const otherName = await runGuardedCreate(
      env.DB,
      projectCommand({ values: { ...projectCommand().values, name: "Other" } }),
    );
    const otherTeams = await runGuardedCreate(
      env.DB,
      projectCommand({ children: [{ kind: "insert", table: "project_team", values: { team_id: "team-1" } }] }),
    );

    for (const result of [otherName, otherTeams]) {
      expect(result).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
    }
    expect(await countRows("project")).toBe(1);
    expect(await readMutationLedgerCounts()).toEqual(ONE_LEDGER);
  });

  it("leaves one root row and one receipt for two simultaneous identical creates", async () => {
    const results = await Promise.all([
      runGuardedCreate(env.DB, projectCommand()),
      runGuardedCreate(env.DB, projectCommand()),
    ]);

    const [written, replayed] = results
      .map(expectSuccess)
      .sort((left, right) => Number(left.replayed) - Number(right.replayed));
    expect(written?.replayed).toBe(false);
    expect(replayed).toEqual({ ok: true, replayed: true, result: written?.result });
    expect(await countRows("project")).toBe(1);
    expect(await countRows("project_team")).toBe(2);
    expect(await readMutationLedgerCounts()).toEqual(ONE_LEDGER);
  });

  it("leaves one root row when both identical creates pass the pre-check before either batch", async () => {
    const first = expectReady(await prepareGuardedCreate(env.DB, projectCommand()));
    const second = expectReady(await prepareGuardedCreate(env.DB, projectCommand()));

    const written = expectSuccess(await first());
    const replayed = await second();

    expect(replayed).toEqual({ ok: true, replayed: true, result: written.result });
    expect(await countRows("project")).toBe(1);
    expect(await countRows("project_team")).toBe(2);
    expect(await readMutationLedgerCounts()).toEqual(ONE_LEDGER);
  });
});

describe("guarded create actor gate", () => {
  it.each(["suspended", "removed"] as const)("returns FORBIDDEN for a %s actor and writes nothing", async (status) => {
    await setActorMemberStatus(ACTOR, status);

    expect(await runGuardedCreate(env.DB, projectCommand())).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await countRows("project")).toBe(0);
    expect(await countRows("project_team")).toBe(0);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });

  it("rejects in SQL when the actor is suspended after the pre-check", async () => {
    const commit = expectReady(await prepareGuardedCreate(env.DB, projectCommand()));
    await setActorMemberStatus(ACTOR, "suspended");

    expect(await commit()).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await countRows("project")).toBe(0);
    expect(await countRows("project_team")).toBe(0);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });
});

describe("guarded create validation", () => {
  const values = projectCommand().values;

  it.each([
    ["a missing owner", { values: { ...values, owner_user_id: undefined } }, "values.owner_user_id"],
    ["a NULL owner", { values: { ...values, owner_user_id: null } }, "values.owner_user_id"],
    ["an impossible start date", { values: { ...values, start_date: "2026-02-30" } }, "values.start_date"],
    ["a target before the start", { values: { ...values, target_date: "2026-02-01" } }, "values.target_date"],
    ["an over-long brief", { values: { ...values, brief: "b".repeat(4001) } }, "values.brief"],
    ["an unknown reporting mode", { values: { ...values, reporting_mode: "weekly" } }, "values.reporting_mode"],
    ["an approval flag of 2", { values: { ...values, requires_owner_approval: 2 } }, "values.requires_owner_approval"],
    ["a lifecycle on create", { values: { ...values, lifecycle: "active" } as never }, "values.lifecycle"],
    ["needs_owner on create", { values: { ...values, needs_owner: 1 } as never }, "values.needs_owner"],
    [
      "a child of another root table",
      { children: [{ kind: "insert", table: "team_membership", values: { user_id: ACTOR } }] as never },
      "children[0].table",
    ],
    [
      "a child insert without its column",
      { children: [{ kind: "insert", table: "project_team", values: {} }] as never },
      "children[0].values.team_id",
    ],
    [
      "a child delete without a match column",
      { children: [{ kind: "delete", table: "project_team", where: {} }] },
      "children[0].where",
    ],
    [
      "too many children",
      {
        children: Array.from({ length: MAX_CHILD_STATEMENTS + 1 }, () => ({
          kind: "insert" as const,
          table: "project_team" as const,
          values: { team_id: "team-1" },
        })),
      },
      "children",
    ],
  ])("rejects %s with a field error and writes nothing", async (_label, overrides, field) => {
    const result = await runGuardedCreate(
      env.DB,
      projectCommand(overrides as Partial<GuardedCreateCommand<"project">>),
    );

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field, message: expect.any(String) }],
    });
    expect(await countRows("project")).toBe(0);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });

  it("checks the date order even when another field is invalid", async () => {
    const result = await runGuardedCreate(
      env.DB,
      projectCommand({ values: { ...values, name: "", target_date: "2026-02-01" } }),
    );

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [
        { field: "values.name", message: expect.any(String) },
        { field: "values.target_date", message: "must not be before start_date" },
      ],
    });
    expect(await countRows("project")).toBe(0);
  });

  it("refuses a create on a table without create columns", async () => {
    const result = await runGuardedCreate(env.DB, {
      actorId: ACTOR,
      transport: "web",
      idempotencyKey: "member-create",
      operation: "member.created",
      resourceTable: "member",
      values: {},
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "resourceTable", message: expect.any(String) }],
    });
  });
});

describe("guarded create constraint failures", () => {
  it("maps a duplicate normalized team name to a field error, never a raw SQLite error", async () => {
    const result = await runGuardedCreate(env.DB, {
      actorId: ACTOR,
      transport: "web",
      idempotencyKey: "team-duplicate",
      operation: "team.created",
      resourceTable: "team",
      values: { name: "ALPHA team", name_normalized: "alpha team" },
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "values.name_normalized", message: "is already taken" }],
    });
    expect(await countRows("team")).toBe(2);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });

  it("maps a child referencing a missing team to a field error and rolls back the root row", async () => {
    const result = await runGuardedCreate(
      env.DB,
      projectCommand({
        children: [
          { kind: "insert", table: "project_team", values: { team_id: "team-1" } },
          { kind: "insert", table: "project_team", values: { team_id: "team-missing" } },
        ],
      }),
    );

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "references", message: "references a row that does not exist" }],
    });
    expect(await countRows("project")).toBe(0);
    expect(await countRows("project_team")).toBe(0);
    expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
  });
});
