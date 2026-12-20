import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_CHILD_STATEMENTS } from "../../src/db/guarded-columns";
import {
  buildGuardedCreateBatch,
  executeGuardedMutationBatch,
  readGuardedMutationState,
} from "../../src/db/guarded-mutation-batch";
import {
  MAX_ROOT_CONDITION_TEAM_IDS,
  renderGuardedRootCondition,
  type GuardedRootCondition,
} from "../../src/db/guarded-root-conditions";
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
  removeTeamMembership,
  seedActor,
  seedTeam,
  seedTeamMembership,
  setActorMemberRole,
  setActorMemberStatus,
} from "../helpers/db-mutation-fixture";

// TASK-036 guarded create root conditions (reopened for TASK-039): the
// allowlisted `actor_in_teams` and `eligible_project_owner` conditions are
// ANDed into the root INSERT, so a membership change that lands between the
// pre-check and the batch writes nothing and returns PRECONDITION_FAILED.

const ACTOR = "actor-director";
const OWNER_ACTOR = "actor-owner";
const CANDIDATE = "user-candidate";
const STAFF = "user-staff";
const NO_LEDGER = { mutationReceipts: 0, auditEvents: 0, outboxEvents: 0 };
const ONE_LEDGER = { mutationReceipts: 1, auditEvents: 1, outboxEvents: 1 };
const TEAMS = ["team-1", "team-2"];

function conditions(
  ownerUserId = CANDIDATE,
  teamIds: readonly string[] = TEAMS,
): GuardedRootCondition[] {
  return [
    { kind: "actor_in_teams", teamIds },
    { kind: "eligible_project_owner", userId: ownerUserId, teamIds },
  ];
}

/** `["team-1", <hole>]`: JSON-encodes the hole as `null`. */
function holeyTeamIds(): string[] {
  const teamIds = ["team-1"];
  teamIds.length = 2;
  return teamIds;
}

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
      owner_user_id: CANDIDATE,
    },
    children: TEAMS.map((teamId) => ({ kind: "insert", table: "project_team", values: { team_id: teamId } })),
    rootConditions: conditions(),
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

async function countRows(table: "project" | "project_team"): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table}`).first<{ total: number }>();
  return row?.total ?? 0;
}

async function expectNothingWritten(): Promise<void> {
  expect(await countRows("project")).toBe(0);
  expect(await countRows("project_team")).toBe(0);
  expect(await readMutationLedgerCounts()).toEqual(NO_LEDGER);
}

beforeEach(async () => {
  await resetDomainTables();
  await seedTeam("team-1", "Alpha Team");
  await seedTeam("team-2", "Beta Team");
  await seedTeam("team-3", "Gamma Team");
  await seedActor(ACTOR);
  await seedActor(OWNER_ACTOR, "active", "owner");
  await seedActor(CANDIDATE, "active", "cto");
  await seedActor(STAFF, "active", "staff");
  await seedTeamMembership("team-1", ACTOR);
  await seedTeamMembership("team-2", ACTOR);
  await seedTeamMembership("team-2", CANDIDATE);
  await seedTeamMembership("team-1", STAFF);
});

describe("guarded create root conditions that hold", () => {
  it("writes the root, children and ledger when the actor is in every team and the owner is eligible", async () => {
    const created = expectSuccess(await runGuardedCreate(env.DB, projectCommand()));

    expect(created.replayed).toBe(false);
    expect(await countRows("project")).toBe(1);
    expect(await countRows("project_team")).toBe(2);
    expect(await readMutationLedgerCounts()).toEqual(ONE_LEDGER);
  });

  it("lets an owner actor attach teams they do not belong to and name an owner without teams", async () => {
    expectSuccess(
      await runGuardedCreate(
        env.DB,
        projectCommand({
          actorId: OWNER_ACTOR,
          values: { ...projectCommand().values, owner_user_id: OWNER_ACTOR },
          rootConditions: conditions(OWNER_ACTOR, ["team-3"]),
          children: [{ kind: "insert", table: "project_team", values: { team_id: "team-3" } }],
        }),
      ),
    );

    expect(await countRows("project")).toBe(1);
  });

  it("commits with the largest condition lists and child count in one batch", async () => {
    const teamIds = Array.from({ length: MAX_ROOT_CONDITION_TEAM_IDS }, (_, index) => `bulk-team-${index}`);
    for (const teamId of teamIds) {
      await seedTeam(teamId, `Bulk ${teamId}`);
      await seedTeamMembership(teamId, ACTOR);
    }
    await seedTeamMembership(teamIds[0] ?? "", CANDIDATE);

    expectSuccess(
      await runGuardedCreate(
        env.DB,
        projectCommand({
          rootConditions: conditions(CANDIDATE, teamIds),
          children: teamIds.map((teamId) => ({ kind: "insert", table: "project_team", values: { team_id: teamId } })),
        }),
      ),
    );

    expect(MAX_ROOT_CONDITION_TEAM_IDS).toBe(MAX_CHILD_STATEMENTS);
    expect(await countRows("project_team")).toBe(MAX_ROOT_CONDITION_TEAM_IDS);
  });
});

describe("guarded create root conditions that do not hold", () => {
  it.each([
    ["a suspended accountable owner", () => setActorMemberStatus(CANDIDATE, "suspended")],
    ["a removed accountable owner", () => setActorMemberStatus(CANDIDATE, "removed")],
    ["a Staff accountable owner", () => setActorMemberRole(CANDIDATE, "staff")],
    ["an accountable owner outside every listed team", () => removeTeamMembership("team-2", CANDIDATE)],
  ] as const)("returns PRECONDITION_FAILED eligible_project_owner for %s and writes nothing", async (_label, change) => {
    await change();

    expect(await runGuardedCreate(env.DB, projectCommand())).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_project_owner",
    });
    await expectNothingWritten();
  });

  it("returns PRECONDITION_FAILED eligible_project_owner for an owner without a member row", async () => {
    const command = projectCommand({ rootConditions: conditions("user-absent") });

    expect(await runGuardedCreate(env.DB, command)).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_project_owner",
    });
    await expectNothingWritten();
  });

  it("returns PRECONDITION_FAILED actor_in_teams when the actor misses one listed team", async () => {
    await removeTeamMembership("team-1", ACTOR);

    expect(await runGuardedCreate(env.DB, projectCommand())).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "actor_in_teams",
    });
    await expectNothingWritten();
  });

  it("reports actor_in_teams before eligible_project_owner whatever the caller order", async () => {
    await removeTeamMembership("team-1", ACTOR);
    await setActorMemberStatus(CANDIDATE, "suspended");
    const reversed = conditions().toReversed();

    expect(await runGuardedCreate(env.DB, projectCommand({ rootConditions: reversed }))).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "actor_in_teams",
    });
  });

  it("returns FORBIDDEN, not a condition failure, when the actor is no longer active", async () => {
    await setActorMemberStatus(ACTOR, "suspended");
    await setActorMemberStatus(CANDIDATE, "suspended");

    expect(await runGuardedCreate(env.DB, projectCommand())).toEqual({ ok: false, code: "FORBIDDEN" });
    await expectNothingWritten();
  });

  it("binds SQL-shaped ids as data, so they never satisfy a condition", async () => {
    const command = projectCommand({ rootConditions: conditions(CANDIDATE, ["team-1') OR 1=1 --"]) });

    expect(await runGuardedCreate(env.DB, command)).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "actor_in_teams",
    });
    await expectNothingWritten();
  });

  it("replays a committed receipt even when a condition stopped holding afterwards", async () => {
    const first = expectSuccess(await runGuardedCreate(env.DB, projectCommand()));
    await setActorMemberStatus(CANDIDATE, "suspended");

    expect(await runGuardedCreate(env.DB, projectCommand())).toEqual({
      ok: true,
      replayed: true,
      result: first.result,
    });
    expect(await countRows("project")).toBe(1);
  });
});

describe("guarded create root conditions racing the pre-check", () => {
  it("writes nothing when the accountable owner is suspended after the pre-check", async () => {
    const commit = expectReady(await prepareGuardedCreate(env.DB, projectCommand()));
    await setActorMemberStatus(CANDIDATE, "suspended");

    expect(await commit()).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_project_owner",
    });
    await expectNothingWritten();
  });

  it("writes nothing when the actor leaves a listed team after the pre-check", async () => {
    const commit = expectReady(await prepareGuardedCreate(env.DB, projectCommand()));
    await removeTeamMembership("team-2", ACTOR);

    expect(await commit()).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_in_teams" });
    await expectNothingWritten();
  });

  it("returns FORBIDDEN when the actor is suspended along with the owner after the pre-check", async () => {
    const commit = expectReady(await prepareGuardedCreate(env.DB, projectCommand()));
    await setActorMemberStatus(ACTOR, "suspended");
    await setActorMemberStatus(CANDIDATE, "suspended");

    expect(await commit()).toEqual({ ok: false, code: "FORBIDDEN" });
    await expectNothingWritten();
  });

  it("writes nothing when a batch carries a false condition, without the orchestration pre-check", async () => {
    await setActorMemberStatus(CANDIDATE, "suspended");
    const plan = buildGuardedCreateBatch(env.DB, {
      mutationId: crypto.randomUUID(),
      actorId: ACTOR,
      transport: "web",
      idempotencyKey: "direct-create",
      operation: "project.created",
      payloadDigest: "digest",
      resourceTable: "project",
      resourceId: "project-direct",
      values: projectCommand().values,
      children: projectCommand().children,
      rootConditions: conditions(),
      auditPayloadJson: "{}",
      outboxPayloadJson: "{}",
    });

    expect(await executeGuardedMutationBatch(env.DB, plan)).toEqual({
      applied: false,
      reason: "guard_rejected",
    });
    await expectNothingWritten();
  });
});

describe("guarded create root condition validation", () => {
  const tooMany = Array.from({ length: MAX_ROOT_CONDITION_TEAM_IDS + 1 }, (_, index) => `team-${index}`);

  it.each([
    ["not an array", { kind: "actor_in_teams", teamIds: TEAMS }, "rootConditions"],
    ["an unknown kind", [{ kind: "raw_sql", teamIds: TEAMS }], "rootConditions[0].kind"],
    ["a repeated kind", [...conditions(), { kind: "actor_in_teams", teamIds: TEAMS }], "rootConditions[2].kind"],
    ["an extra field", [{ kind: "actor_in_teams", teamIds: TEAMS, sql: "1=1" }], "rootConditions[0].sql"],
    ["an empty team list", [{ kind: "actor_in_teams", teamIds: [] }], "rootConditions[0].teamIds"],
    ["too many team ids", [{ kind: "actor_in_teams", teamIds: tooMany }], "rootConditions[0].teamIds"],
    ["a repeated team id", [{ kind: "actor_in_teams", teamIds: ["team-1", "team-1"] }], "rootConditions[0].teamIds"],
    ["a missing owner id", [{ kind: "eligible_project_owner", teamIds: TEAMS }], "rootConditions[0].userId"],
    ["a sparse team list of one hole", [{ kind: "actor_in_teams", teamIds: new Array(1) }], "rootConditions[0].teamIds"],
    ["a team list with a trailing hole", [{ kind: "actor_in_teams", teamIds: holeyTeamIds() }], "rootConditions[0].teamIds"],
    [
      "an owner team list with a hole",
      [{ kind: "eligible_project_owner", userId: CANDIDATE, teamIds: holeyTeamIds() }],
      "rootConditions[0].teamIds",
    ],
    ["a hole in the condition list", new Array(1), "rootConditions[0]"],
  ] as const)("returns VALIDATION_FAILED for %s and writes nothing", async (_label, rootConditions, field) => {
    const command = projectCommand({ rootConditions: rootConditions as unknown as GuardedRootCondition[] });

    const result = await runGuardedCreate(env.DB, command);

    expect(result).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(!result.ok && result.code === "VALIDATION_FAILED" && result.fieldErrors.map((error) => error.field)).toContain(
      field,
    );
    await expectNothingWritten();
  });

  it("refuses a condition on a table that does not allow it", async () => {
    const result = await runGuardedCreate(env.DB, {
      actorId: ACTOR,
      transport: "web",
      idempotencyKey: "team-create",
      operation: "team.created",
      resourceTable: "team",
      values: { name: "Delta Team", name_normalized: "delta team" },
      rootConditions: [{ kind: "actor_in_teams", teamIds: TEAMS }],
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "rootConditions[0].kind", message: "is not allowed on team" }],
    });
  });

  it("throws before any SQL when a batch is built with an invalid condition", () => {
    expect(() =>
      buildGuardedCreateBatch(env.DB, {
        mutationId: crypto.randomUUID(),
        actorId: ACTOR,
        transport: "web",
        idempotencyKey: "direct-create",
        operation: "project.created",
        payloadDigest: "digest",
        resourceTable: "project",
        resourceId: "project-direct",
        values: projectCommand().values,
        rootConditions: [{ kind: "actor_in_teams", teamIds: [] }],
        auditPayloadJson: "{}",
        outboxPayloadJson: "{}",
      }),
    ).toThrow(TypeError);
  });
});

describe("guarded root condition SQL and read-only re-check", () => {
  async function holds(condition: GuardedRootCondition, actorId: string): Promise<number | undefined> {
    const rendered = renderGuardedRootCondition(condition, actorId);
    const row = await env.DB.prepare(`SELECT ${rendered.sql} AS holds`)
      .bind(...rendered.params)
      .first<{ holds: number }>();
    return row?.holds;
  }

  it.each([
    ["only a null id", [null]],
    ["a member team and a null id", ["team-1", null]],
    ["a non-string id", [1]],
  ])("never holds actor_in_teams for a list with %s, even when built past validation", async (_label, teamIds) => {
    const condition = { kind: "actor_in_teams", teamIds } as unknown as GuardedRootCondition;

    expect(await holds(condition, ACTOR)).toBe(0);
  });

  it("does not let a suspended owner bypass actor_in_teams", async () => {
    await setActorMemberStatus(OWNER_ACTOR, "suspended");

    const state = await readGuardedMutationState(env.DB, {
      actorId: OWNER_ACTOR,
      idempotencyKey: "read-only",
      resources: [],
      rootConditions: [{ kind: "actor_in_teams", teamIds: ["team-3"] }],
    });

    expect(state.rootConditionsHold).toEqual([false]);
  });

  it.each([
    ["an empty team list", { kind: "actor_in_teams", teamIds: [] }],
    ["a sparse team list", { kind: "actor_in_teams", teamIds: new Array(1) }],
    ["an extra field", { kind: "actor_in_teams", teamIds: TEAMS, sql: "1=1" }],
  ])("throws before any SQL when the re-check reads %s", async (_label, condition) => {
    await expect(
      readGuardedMutationState(env.DB, {
        actorId: ACTOR,
        idempotencyKey: "read-only",
        resources: [],
        rootConditions: [condition as unknown as GuardedRootCondition],
      }),
    ).rejects.toThrow(TypeError);
  });

  it("throws before any SQL when a batch is built with a sparse team list", () => {
    expect(() =>
      buildGuardedCreateBatch(env.DB, {
        mutationId: crypto.randomUUID(),
        actorId: ACTOR,
        transport: "web",
        idempotencyKey: "direct-create",
        operation: "project.created",
        payloadDigest: "digest",
        resourceTable: "project",
        resourceId: "project-direct",
        values: projectCommand().values,
        rootConditions: [{ kind: "actor_in_teams", teamIds: holeyTeamIds() }],
        auditPayloadJson: "{}",
        outboxPayloadJson: "{}",
      }),
    ).toThrow(TypeError);
  });
});
