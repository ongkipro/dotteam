import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  prepareGuardedMutation,
  runGuardedMutation,
  type GuardedMutationCommand,
  type GuardedMutationResult,
} from "../../src/lib/guarded-mutation";
import { resetDomainTables } from "../helpers/db-domain-reset";
import {
  readGuardedMutationTables,
  readTeamMemberIds,
  seedActor,
  seedTeam,
  seedTeamMembership,
  seedUser,
  setActorMemberStatus,
} from "../helpers/db-mutation-fixture";

// TASK-036 child statements on a guarded update: inserts and deletes gated on
// the root row's `last_mutation_id` stamp; empty `changes` is allowed with at
// least one child statement and the root still bumps version, stamp and
// `updated_at`.

const ACTOR = "actor-alpha";
const TEAM = "team-1";
const OTHER_TEAM = "team-2";
const OLD_UPDATED_AT = "2026-01-01T00:00:00Z";

function membershipCommand(
  overrides: Partial<GuardedMutationCommand<"team">> = {},
): GuardedMutationCommand<"team"> {
  return {
    actorId: ACTOR,
    transport: "web",
    idempotencyKey: "member-add-1",
    operation: "team.member_added",
    resourceTable: "team",
    resourceId: TEAM,
    expectedVersion: 1,
    changes: {},
    children: [{ kind: "insert", table: "team_membership", values: { user_id: "user-bravo" } }],
    ...overrides,
  };
}

function expectSuccess(result: GuardedMutationResult) {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result)}`);
  }
  return result;
}

/** `[<hole>, <valid insert>]`: JSON cannot represent the hole, so validation must catch it. */
function sparseChildren(): unknown[] {
  const children: unknown[] = new Array(2);
  children[1] = { kind: "insert", table: "team_membership", values: { user_id: "user-bravo" } };
  return children;
}

async function readTeamUpdatedAt(teamId: string): Promise<string | undefined> {
  const row = await env.DB.prepare("SELECT updated_at FROM team WHERE id = ?")
    .bind(teamId)
    .first<{ updated_at: string }>();
  return row?.updated_at;
}

beforeEach(async () => {
  await resetDomainTables();
  await seedActor(ACTOR);
  await seedUser("user-bravo");
  await seedUser("user-charlie");
  await seedTeam(TEAM, "Original");
  await seedTeam(OTHER_TEAM, "Other");
  await seedTeamMembership(TEAM, "user-charlie");
  await seedTeamMembership(OTHER_TEAM, "user-charlie");
  await env.DB.prepare("UPDATE team SET updated_at = ?").bind(OLD_UPDATED_AT).run();
});

describe("child-only guarded update", () => {
  it("inserts the child and still bumps the root version, stamp and updated_at", async () => {
    const result = expectSuccess(await runGuardedMutation(env.DB, membershipCommand()));

    expect(result.result).toMatchObject({ resourceType: "team", resourceId: TEAM, version: 2 });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Original", version: 2, lastMutationId: result.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
    expect(await readTeamUpdatedAt(TEAM)).not.toBe(OLD_UPDATED_AT);
    expect(await readTeamMemberIds(TEAM)).toEqual(["user-bravo", "user-charlie"]);
    const audit = await env.DB.prepare("SELECT payload_json FROM audit_event").first<{ payload_json: string }>();
    expect(JSON.parse(audit?.payload_json ?? "null")).toEqual({
      changes: {},
      children: [{ kind: "insert", table: "team_membership", values: { user_id: "user-bravo" } }],
      expectedVersion: 1,
    });
  });

  it("deletes only the root's own child rows", async () => {
    const result = expectSuccess(
      await runGuardedMutation(
        env.DB,
        membershipCommand({
          idempotencyKey: "member-remove-1",
          operation: "team.member_removed",
          children: [{ kind: "delete", table: "team_membership", where: { user_id: "user-charlie" } }],
        }),
      ),
    );

    expect(result.result.version).toBe(2);
    expect(await readTeamMemberIds(TEAM)).toEqual([]);
    expect(await readTeamMemberIds(OTHER_TEAM)).toEqual(["user-charlie"]);
  });

  it("combines column changes with child statements in one batch", async () => {
    const result = expectSuccess(
      await runGuardedMutation(
        env.DB,
        membershipCommand({
          changes: { name: "Renamed", name_normalized: "renamed" },
          children: [
            { kind: "insert", table: "team_membership", values: { user_id: "user-bravo" } },
            { kind: "delete", table: "team_membership", where: { user_id: "user-charlie" } },
          ],
        }),
      ),
    );

    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Renamed", version: 2, lastMutationId: result.result.mutationId },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
    expect(await readTeamMemberIds(TEAM)).toEqual(["user-bravo"]);
  });

  it("writes nothing for a stale child-only update", async () => {
    const result = await runGuardedMutation(env.DB, membershipCommand({ expectedVersion: 2 }));

    expect(result).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 1 });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Original", version: 1, lastMutationId: null },
      mutationReceipts: 0,
      auditEvents: 0,
      outboxEvents: 0,
    });
    expect(await readTeamUpdatedAt(TEAM)).toBe(OLD_UPDATED_AT);
    expect(await readTeamMemberIds(TEAM)).toEqual(["user-charlie"]);
  });

  it("writes no child for the loser of two concurrent child-only updates", async () => {
    const first = await prepareGuardedMutation(env.DB, membershipCommand({ idempotencyKey: "key-a" }));
    const second = await prepareGuardedMutation(
      env.DB,
      membershipCommand({
        idempotencyKey: "key-b",
        children: [{ kind: "delete", table: "team_membership", where: { user_id: "user-charlie" } }],
      }),
    );
    if (first.status !== "ready" || second.status !== "ready") {
      throw new Error("expected two ready mutations");
    }

    expectSuccess(await first.commit());
    const loser = await second.commit();

    expect(loser).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 2 });
    expect(await readTeamMemberIds(TEAM)).toEqual(["user-bravo", "user-charlie"]);
    expect(await readGuardedMutationTables(TEAM)).toMatchObject({
      team: { version: 2 },
      mutationReceipts: 1,
      auditEvents: 1,
      outboxEvents: 1,
    });
  });

  it("writes nothing for a revoked actor after the pre-check", async () => {
    const prepared = await prepareGuardedMutation(env.DB, membershipCommand());
    if (prepared.status !== "ready") {
      throw new Error("expected a ready mutation");
    }
    await setActorMemberStatus(ACTOR, "suspended");

    expect(await prepared.commit()).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readTeamMemberIds(TEAM)).toEqual(["user-charlie"]);
    expect(await readGuardedMutationTables(TEAM)).toMatchObject({ team: { version: 1 }, mutationReceipts: 0 });
  });

  it("replays a child-only update and rejects the same key with other children", async () => {
    const first = expectSuccess(await runGuardedMutation(env.DB, membershipCommand()));

    expect(await runGuardedMutation(env.DB, membershipCommand())).toEqual({
      ok: true,
      replayed: true,
      result: first.result,
    });
    expect(
      await runGuardedMutation(
        env.DB,
        membershipCommand({
          children: [{ kind: "insert", table: "team_membership", values: { user_id: "user-charlie" } }],
        }),
      ),
    ).toEqual({ ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" });
  });
});

describe("child statement validation and constraints", () => {
  it("rejects empty changes without a child statement", async () => {
    const result = await runGuardedMutation(env.DB, membershipCommand({ children: [] }));

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "changes", message: expect.any(String) }],
    });
  });

  it.each([
    [
      "a child table of another root",
      [{ kind: "insert", table: "project_team", values: { team_id: TEAM } }],
      "children[0].table",
    ],
    ["an unknown kind", [{ kind: "upsert", table: "team_membership", values: { user_id: "x" } }], "children[0].kind"],
    [
      "a parent column in the values",
      [{ kind: "insert", table: "team_membership", values: { user_id: "user-bravo", team_id: OTHER_TEAM } }],
      "children[0].values.team_id",
    ],
    ["a NULL child value", [{ kind: "insert", table: "team_membership", values: { user_id: null } }], "children[0].values.user_id"],
    [
      "an Object.prototype key in the values",
      [{ kind: "insert", table: "team_membership", values: { user_id: "user-bravo", constructor: "x" } }],
      "children[0].values.constructor",
    ],
    [
      "an Object.prototype key as the only match column",
      [{ kind: "delete", table: "team_membership", where: { toString: "x" } }],
      "children[0].where.toString",
    ],
    [
      "a where on an insert",
      [{ kind: "insert", table: "team_membership", values: { user_id: "user-bravo" }, where: { user_id: "user-charlie" } }],
      "children[0].where",
    ],
    [
      "a values on a delete",
      [{ kind: "delete", table: "team_membership", where: { user_id: "user-charlie" }, values: { user_id: "x" } }],
      "children[0].values",
    ],
    [
      "a non-JSON extra field",
      [{ kind: "insert", table: "team_membership", values: { user_id: "user-bravo" }, extra: new Date(0) }],
      "children[0].extra",
    ],
    [
      "a NaN extra field",
      [{ kind: "insert", table: "team_membership", values: { user_id: "user-bravo" }, extra: Number.NaN }],
      "children[0].extra",
    ],
    ["a hole in the children array", sparseChildren(), "children[0]"],
  ])("rejects %s before SQL", async (_label, children, field) => {
    const result = await runGuardedMutation(env.DB, membershipCommand({ children: children as never }));

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field, message: expect.any(String) }],
    });
    expect(await readTeamMemberIds(OTHER_TEAM)).toEqual(["user-charlie"]);
  });

  it("maps an existing membership to a field error and rolls back the root bump", async () => {
    const result = await runGuardedMutation(
      env.DB,
      membershipCommand({
        children: [{ kind: "insert", table: "team_membership", values: { user_id: "user-charlie" } }],
      }),
    );

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "children", message: "is already taken" }],
    });
    expect(await readGuardedMutationTables(TEAM)).toEqual({
      team: { name: "Original", version: 1, lastMutationId: null },
      mutationReceipts: 0,
      auditEvents: 0,
      outboxEvents: 0,
    });
  });
});
