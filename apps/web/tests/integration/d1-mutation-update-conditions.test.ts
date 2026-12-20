import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { buildGuardedMutationBatch, readGuardedMutationState } from "../../src/db/guarded-mutation-batch";
import {
  renderGuardedRootCondition,
  type GuardedRootCondition,
} from "../../src/db/guarded-root-conditions";
import {
  prepareGuardedMutation,
  runGuardedComposite,
  runGuardedCreate,
  runGuardedMutation,
  type GuardedMutationCommand,
} from "../../src/lib/guarded-mutation";
import { resetDomainTables } from "../helpers/db-domain-reset";
import {
  readGuardedMutationTables,
  readTeamMemberIds,
  seedActor,
  seedProject,
  seedTeam,
  seedTeamMembership,
  setActorMemberStatus,
} from "../helpers/db-mutation-fixture";

// TASK-036 guarded update root conditions (reopened for TASK-040 team
// commands): `active_member`, `team_has_member` and
// `keeps_project_owners_in_teams` are ANDed into the root UPDATE of a single
// guarded update, so a change that lands between the pre-check and the batch
// writes nothing and returns PRECONDITION_FAILED. Composites and creates do
// not accept them.

const ACTOR = "actor-owner";
const MEMBER = "user-member";
const LEADER = "user-leader";
const TEAM = "team-1";
const OTHER_TEAM = "team-2";
const UNCHANGED = { mutationReceipts: 0, auditEvents: 0, outboxEvents: 0 };

beforeEach(async () => {
  await resetDomainTables();
  await seedActor(ACTOR, "active", "owner");
  await seedActor(MEMBER, "active", "staff");
  await seedActor(LEADER, "active", "director");
  await seedTeam(TEAM, "Alpha Team");
  await seedTeam(OTHER_TEAM, "Beta Team");
  await seedTeamMembership(TEAM, LEADER);
});

function addCommand(overrides: Partial<GuardedMutationCommand<"team">> = {}): GuardedMutationCommand<"team"> {
  return {
    actorId: ACTOR,
    transport: "web",
    idempotencyKey: "add-1",
    operation: "team.member_added",
    resourceTable: "team",
    resourceId: TEAM,
    expectedVersion: 1,
    changes: {},
    children: [{ kind: "insert", table: "team_membership", values: { user_id: MEMBER } }],
    rootConditions: [{ kind: "active_member", userId: MEMBER }],
    ...overrides,
  };
}

function removeCommand(
  userId: string,
  overrides: Partial<GuardedMutationCommand<"team">> = {},
): GuardedMutationCommand<"team"> {
  return {
    actorId: ACTOR,
    transport: "web",
    idempotencyKey: "remove-1",
    operation: "team.member_removed",
    resourceTable: "team",
    resourceId: TEAM,
    expectedVersion: 1,
    changes: {},
    children: [{ kind: "delete", table: "team_membership", where: { user_id: userId } }],
    rootConditions: [
      { kind: "team_has_member", userId },
      { kind: "keeps_project_owners_in_teams", userId },
    ],
    ...overrides,
  };
}

async function attachProjectTeams(projectId: string, teamIds: readonly string[]): Promise<void> {
  await env.DB.batch(
    teamIds.map((teamId) =>
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(projectId, teamId),
    ),
  );
}

async function expectTeamUnchanged(): Promise<void> {
  const tables = await readGuardedMutationTables(TEAM);
  expect(tables).toEqual({ team: { name: "Alpha Team", version: 1, lastMutationId: null }, ...UNCHANGED });
}

describe("guarded update root conditions", () => {
  it("applies an add when the member is active", async () => {
    const result = await runGuardedMutation(env.DB, addCommand());

    expect(result).toMatchObject({ ok: true, replayed: false, result: { resourceId: TEAM, version: 2 } });
    expect(await readTeamMemberIds(TEAM)).toEqual([LEADER, MEMBER].sort());
  });

  it("refuses an add whose member was suspended between the pre-check and the batch", async () => {
    const prepared = await prepareGuardedMutation(env.DB, addCommand());
    expect(prepared.status).toBe("ready");
    await setActorMemberStatus(MEMBER, "suspended");

    const result = prepared.status === "ready" ? await prepared.commit() : null;

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "active_member" });
    expect(await readTeamMemberIds(TEAM)).toEqual([LEADER]);
    await expectTeamUnchanged();
  });

  it("refuses a removal whose member left the team between the pre-check and the batch", async () => {
    await seedTeamMembership(TEAM, MEMBER);
    const prepared = await prepareGuardedMutation(env.DB, removeCommand(MEMBER));
    expect(prepared.status).toBe("ready");
    await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(TEAM, MEMBER).run();

    const result = prepared.status === "ready" ? await prepared.commit() : null;

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "team_has_member" });
    await expectTeamUnchanged();
  });

  it("refuses a removal that would leave a project owner outside every participating team", async () => {
    await seedProject("project-1", LEADER);
    await attachProjectTeams("project-1", [TEAM]);

    expect(await runGuardedMutation(env.DB, removeCommand(LEADER))).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "keeps_project_owners_in_teams",
    });
    expect(await readTeamMemberIds(TEAM)).toEqual([LEADER]);
    await expectTeamUnchanged();
  });

  it("refuses the removal when the owner joined the other team only after the pre-check left it", async () => {
    await seedTeamMembership(OTHER_TEAM, LEADER);
    await seedProject("project-1", LEADER);
    await attachProjectTeams("project-1", [TEAM, OTHER_TEAM]);
    const prepared = await prepareGuardedMutation(env.DB, removeCommand(LEADER));
    expect(prepared.status).toBe("ready");
    await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?")
      .bind(OTHER_TEAM, LEADER)
      .run();

    const result = prepared.status === "ready" ? await prepared.commit() : null;

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "keeps_project_owners_in_teams" });
    await expectTeamUnchanged();
  });

  it("reports a stale version before a failing condition, at the pre-check and after the batch", async () => {
    await setActorMemberStatus(MEMBER, "suspended");

    expect(await runGuardedMutation(env.DB, addCommand({ expectedVersion: 4 }))).toEqual({
      ok: false,
      code: "VERSION_CONFLICT",
      currentVersion: 1,
    });
    expect(await runGuardedMutation(env.DB, addCommand({ resourceId: "team-absent" }))).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
  });

  it("replays a committed removal although its conditions no longer hold", async () => {
    await seedTeamMembership(TEAM, MEMBER);
    const first = await runGuardedMutation(env.DB, removeCommand(MEMBER));
    expect(first.ok).toBe(true);

    const replay = await runGuardedMutation(env.DB, removeCommand(MEMBER));

    expect(replay).toEqual(first.ok ? { ...first, replayed: true } : null);
  });

  it.each([
    ["a create condition on an update", [{ kind: "actor_in_teams", teamIds: [TEAM] }], "rootConditions[0].kind"],
    ["a missing user id", [{ kind: "active_member" }], "rootConditions[0].userId"],
    ["an extra field", [{ kind: "team_has_member", userId: MEMBER, teamId: OTHER_TEAM }], "rootConditions[0].teamId"],
  ] as const)("returns VALIDATION_FAILED for %s and writes nothing", async (_label, rootConditions, field) => {
    const result = await runGuardedMutation(
      env.DB,
      addCommand({ rootConditions: rootConditions as unknown as GuardedRootCondition[] }),
    );

    expect(result).toMatchObject({ ok: false, code: "VALIDATION_FAILED", fieldErrors: [{ field }] });
    await expectTeamUnchanged();
  });

  it("refuses an update condition on a create", async () => {
    const result = await runGuardedCreate(env.DB, {
      actorId: ACTOR,
      transport: "web",
      idempotencyKey: "create-1",
      operation: "team.created",
      resourceTable: "team",
      values: { name: "Gamma Team", name_normalized: "gamma team" },
      rootConditions: [{ kind: "active_member", userId: MEMBER }],
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "rootConditions[0].kind", message: "is not allowed on team" }],
    });
  });

  it("refuses root conditions on a composite step instead of dropping them", async () => {
    const result = await runGuardedComposite(env.DB, {
      actorId: ACTOR,
      transport: "web",
      idempotencyKey: "composite-1",
      operation: "team.member_added",
      steps: [{ ...addCommand(), rootConditions: [{ kind: "active_member", userId: "user-absent" }] } as never],
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "steps[0].rootConditions", message: "is not allowed on a composite step" }],
    });
    await expectTeamUnchanged();
  });

  it("throws before any SQL when a root-row condition is rendered without the row id", () => {
    expect(() => renderGuardedRootCondition({ kind: "team_has_member", userId: MEMBER }, ACTOR)).toThrow(TypeError);
    expect(() =>
      renderGuardedRootCondition({ kind: "keeps_project_owners_in_teams", userId: MEMBER }, ACTOR),
    ).toThrow(TypeError);
  });

  it("throws before any SQL when the re-check reads a root-row condition without the row id", async () => {
    await expect(
      readGuardedMutationState(env.DB, {
        actorId: ACTOR,
        idempotencyKey: "read-only",
        resources: [],
        rootConditions: [{ kind: "team_has_member", userId: MEMBER }],
      }),
    ).rejects.toThrow(TypeError);
  });

  it("throws before any SQL when an update batch is built with an invalid condition", () => {
    expect(() =>
      buildGuardedMutationBatch(env.DB, {
        mutationId: crypto.randomUUID(),
        actorId: ACTOR,
        transport: "web",
        idempotencyKey: "direct-update",
        operation: "team.member_added",
        payloadDigest: "digest",
        resourceTable: "team",
        resourceId: TEAM,
        expectedVersion: 1,
        changes: {},
        children: [{ kind: "insert", table: "team_membership", values: { user_id: MEMBER } }],
        rootConditions: [{ kind: "actor_in_teams", teamIds: [TEAM] }],
        auditPayloadJson: "{}",
        outboxPayloadJson: "{}",
      }),
    ).toThrow(TypeError);
  });
});
