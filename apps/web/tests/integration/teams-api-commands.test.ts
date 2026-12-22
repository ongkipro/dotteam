import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { teamCommandResponseSchema } from "@dotteam/shared/contracts/teams";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  MEMBER_ALREADY_IN_TEAM_MESSAGE,
  MEMBER_NOT_ACTIVE_MESSAGE,
  MEMBER_NOT_IN_TEAM_MESSAGE,
  TEAM_NAME_TAKEN_MESSAGE,
  createTeam,
} from "../../src/lib/teams/team-commands";
import { UNKNOWN_FIELD_MESSAGE } from "../../src/lib/projects/project-create";
import { expectApiError } from "../helpers/api-envelope";
import {
  SEEDED_TEAM_LEDGER,
  TEAM_IDS,
  TEAM_USERS,
  countTeamLedger,
  readTeamRow,
  readTeamUserIds,
  resetTeamRows,
  setupTeamApiFixture,
  teamApi,
  type TeamApiFixture,
  type TeamApiMember,
} from "../helpers/team-fixture";

// TASK-040 owner-only team commands: create, rename, add an active member,
// remove a member. Each is one TASK-036 guarded mutation on the `team` row
// with gated `team_membership` writes, audit, receipt and outbox.

const TEAMS_PATH = "/api/v1/teams";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let fixture: TeamApiFixture;

beforeAll(async () => {
  fixture = await setupTeamApiFixture();
});

beforeEach(async () => {
  await resetTeamRows();
});

function createAs(member: TeamApiMember, body: unknown, key: string | null = "team-create-1") {
  return teamApi(member, TEAMS_PATH, { method: "POST", body, idempotencyKey: key ?? undefined });
}

function renameAs(member: TeamApiMember, teamId: string, body: unknown, key = "team-rename-1") {
  return teamApi(member, `${TEAMS_PATH}/${teamId}`, { method: "PATCH", body, idempotencyKey: key });
}

function addAs(member: TeamApiMember, teamId: string, body: unknown, key = "team-add-1") {
  return teamApi(member, `${TEAMS_PATH}/${teamId}/members`, { method: "POST", body, idempotencyKey: key });
}

function removeAs(member: TeamApiMember, teamId: string, userId: string, body: unknown, key = "team-remove-1") {
  return teamApi(member, `${TEAMS_PATH}/${teamId}/members/${userId}`, {
    method: "DELETE",
    body,
    idempotencyKey: key,
  });
}

async function expectCommand(response: Response, status: 200 | 201) {
  expect(response.status).toBe(status);
  return teamCommandResponseSchema.parse(await response.json());
}

/**
 * `body` as JSON text plus a raw `"__proto__":1` member; in an object literal
 * `__proto__` would set the prototype instead of adding a key.
 */
function withRawProtoKey(body: Record<string, unknown>): string {
  return `${JSON.stringify(body).slice(0, -1)},"__proto__":1}`;
}

/**
 * Asserts a 422 that names exactly `field`, checked by own keys:
 * `expectApiError` compares with object literals, where `__proto__` is no key.
 */
async function expectUnknownFieldNamed(response: Response, field: string): Promise<void> {
  expect(response.status).toBe(422);
  const body = (await response.json()) as {
    ok: boolean;
    error: string;
    requestId: string;
    fieldErrors: Record<string, string[]>;
  };
  expect(Object.keys(body).sort()).toEqual(["error", "fieldErrors", "message", "ok", "requestId"]);
  expect(body.ok).toBe(false);
  expect(body.error).toBe("VALIDATION_FAILED");
  expect(response.headers.get("x-request-id")).toBe(body.requestId);
  expect(Object.keys(body.fieldErrors)).toEqual([field]);
  expect(Object.getOwnPropertyDescriptor(body.fieldErrors, field)?.value).toEqual([UNKNOWN_FIELD_MESSAGE]);
}

async function readLedgerRow(mutationId: string) {
  return env.DB.prepare(
    `SELECT a.action, a.actor_id, a.transport, a.resource_type, a.resource_id, a.resource_version,
            o.event_type, r.operation
     FROM audit_event a
     JOIN outbox_event o ON o.mutation_id = a.mutation_id
     JOIN mutation_receipt r ON r.mutation_id = a.mutation_id
     WHERE a.mutation_id = ?`,
  )
    .bind(mutationId)
    .first();
}

describe("POST /api/v1/teams", () => {
  it("creates a team at version 1 with audit, receipt and outbox", async () => {
    const body = await expectCommand(await createAs(fixture.owner, { name: "  Field   Ops  " }), 201);

    expect(body).toEqual({
      ok: true,
      team: {
        id: expect.stringMatching(UUID_PATTERN),
        name: "Field   Ops",
        memberCount: 0,
        isMember: false,
        version: 1,
      },
      version: 1,
      mutationId: expect.stringMatching(UUID_PATTERN),
    });
    const stored = await env.DB.prepare("SELECT name_normalized, last_mutation_id FROM team WHERE id = ?")
      .bind(body.team.id)
      .first();
    expect(stored).toEqual({ name_normalized: "field ops", last_mutation_id: body.mutationId });
    expect(await readLedgerRow(body.mutationId)).toEqual({
      action: "team.created",
      actor_id: fixture.owner.userId,
      transport: "web",
      resource_type: "team",
      resource_id: body.team.id,
      resource_version: 1,
      event_type: "team.created",
      operation: "team.created",
    });
    expect(await countTeamLedger()).toEqual({
      ...SEEDED_TEAM_LEDGER,
      teams: 4,
      auditEvents: 1,
      mutationReceipts: 1,
      outboxEvents: 1,
    });
  });

  it("replays the same key and payload without writing again", async () => {
    const first = await expectCommand(await createAs(fixture.owner, { name: "Field Ops" }), 201);

    const replay = await expectCommand(await createAs(fixture.owner, { name: "Field Ops" }), 201);

    expect(replay).toEqual(first);
    expect((await countTeamLedger()).teams).toBe(4);
    expect((await countTeamLedger()).mutationReceipts).toBe(1);
  });

  it("answers 409 IDEMPOTENCY_CONFLICT for the same key with another name", async () => {
    await expectCommand(await createAs(fixture.owner, { name: "Field Ops" }), 201);

    const conflict = await createAs(fixture.owner, { name: "Field Sales" });

    await expectApiError(conflict, 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    expect((await countTeamLedger()).teams).toBe(4);
  });

  it("creates one team for two simultaneous identical requests", async () => {
    const [left, right] = await Promise.all([
      createAs(fixture.owner, { name: "Field Ops" }),
      createAs(fixture.owner, { name: "Field Ops" }),
    ]);
    const leftBody = await expectCommand(left, 201);
    const rightBody = await expectCommand(right, 201);

    expect(rightBody.team.id).toBe(leftBody.team.id);
    expect((await countTeamLedger()).teams).toBe(4);
  });

  it.each([
    ["the same name", "Delivery"],
    ["another case and spacing", "  DELIVERY "],
    ["a compatibility form", "Ｄｅｌｉｖｅｒｙ"],
  ])("answers 422 for a duplicate normalized name: %s", async (_label, name) => {
    const response = await createAs(fixture.owner, { name });

    await expectApiError(response, 422, "VALIDATION_FAILED", { fieldErrors: { name: [TEAM_NAME_TAKEN_MESSAGE] } });
    expect(await countTeamLedger()).toEqual(SEEDED_TEAM_LEDGER);
  });

  it.each([
    ["director", () => fixture.director],
    ["cto", () => fixture.cto],
    ["staff", () => fixture.staff],
  ])("answers 403 for a %s and writes nothing", async (_label, member) => {
    await expectApiError(await createAs(member(), { name: "Field Ops" }), 403, "FORBIDDEN");
    expect(await countTeamLedger()).toEqual(SEEDED_TEAM_LEDGER);
  });

  it("answers 403 to a non-owner before checking the key or body", async () => {
    await expectApiError(await createAs(fixture.staff, "not json", null), 403, "FORBIDDEN");
  });

  it.each([
    ["a missing key", { name: "Field Ops" }, null, { idempotencyKey: ["Send an Idempotency-Key header."] }],
    [
      "a malformed key",
      { name: "Field Ops" },
      "bad key!",
      { idempotencyKey: ["Use 1-128 characters: letters, digits, '.', '_', ':' or '-'."] },
    ],
    ["a non-JSON body", "{", "key-1", { body: ["Send a JSON object."] }],
    ["a blank name", { name: "   " }, "key-1", { name: ["Enter a team name."] }],
    ["a long name", { name: "n".repeat(121) }, "key-1", { name: ["Use at most 120 characters."] }],
    ["an unknown field", { name: "Field Ops", version: 3 }, "key-1", { version: ["This field is not accepted."] }],
  ] as [string, unknown, string | null, FieldErrors][])("answers 422 for %s", async (_label, body, key, fieldErrors) => {
    await expectApiError(await createAs(fixture.owner, body, key), 422, "VALIDATION_FAILED", { fieldErrors });
    expect(await countTeamLedger()).toEqual(SEEDED_TEAM_LEDGER);
  });

  it("records transport cli when the service is called by the CLI", async () => {
    const outcome = await createTeam(env.DB, {
      actorId: fixture.owner.userId,
      transport: "cli",
      idempotencyKey: "cli-create",
      bodyText: JSON.stringify({ name: "Field Ops" }),
    });

    expect(outcome.ok).toBe(true);
    const audit = await env.DB.prepare("SELECT transport FROM audit_event").first();
    expect(audit).toEqual({ transport: "cli" });
  });
});

describe("PATCH /api/v1/teams/:teamId", () => {
  it("renames a team and bumps its version", async () => {
    const body = await expectCommand(
      await renameAs(fixture.owner, TEAM_IDS.z, { name: "Operations", expectedVersion: 1 }),
      200,
    );

    expect(body.team).toEqual({ id: TEAM_IDS.z, name: "Operations", memberCount: 0, isMember: false, version: 2 });
    expect(body.version).toBe(2);
    expect(await readLedgerRow(body.mutationId)).toMatchObject({ action: "team.renamed", resource_version: 2 });
    const stored = await env.DB.prepare("SELECT name_normalized FROM team WHERE id = ?").bind(TEAM_IDS.z).first();
    expect(stored).toEqual({ name_normalized: "operations" });
  });

  it("allows a case-only rename of the same team", async () => {
    const body = await expectCommand(
      await renameAs(fixture.owner, TEAM_IDS.z, { name: "OPS", expectedVersion: 1 }),
      200,
    );

    expect(body.team.name).toBe("OPS");
  });

  it("replays a committed rename even though the name is now taken by that team", async () => {
    const first = await expectCommand(
      await renameAs(fixture.owner, TEAM_IDS.z, { name: "Operations", expectedVersion: 1 }),
      200,
    );

    const replay = await expectCommand(
      await renameAs(fixture.owner, TEAM_IDS.z, { name: "Operations", expectedVersion: 1 }),
      200,
    );

    expect(replay).toEqual(first);
    expect((await readTeamRow(TEAM_IDS.z))?.version).toBe(2);
  });

  it("answers 409 VERSION_CONFLICT for a stale version and writes nothing", async () => {
    const response = await renameAs(fixture.owner, TEAM_IDS.z, { name: "Operations", expectedVersion: 2 });

    await expectApiError(response, 409, "VERSION_CONFLICT");
    expect(await readTeamRow(TEAM_IDS.z)).toEqual({ name: "Ops", version: 1 });
    expect(await countTeamLedger()).toEqual(SEEDED_TEAM_LEDGER);
  });

  it("answers 422 when the new name belongs to another team", async () => {
    const response = await renameAs(fixture.owner, TEAM_IDS.z, { name: "engineering", expectedVersion: 1 });

    await expectApiError(response, 422, "VALIDATION_FAILED", { fieldErrors: { name: [TEAM_NAME_TAKEN_MESSAGE] } });
    expect(await readTeamRow(TEAM_IDS.z)).toEqual({ name: "Ops", version: 1 });
  });

  it.each([
    ["an absent team", "team-absent"],
    ["an id longer than 128 characters", "t".repeat(129)],
  ])("answers 404 for %s", async (_label, teamId) => {
    await expectApiError(
      await renameAs(fixture.owner, teamId, { name: "Operations", expectedVersion: 1 }),
      404,
      "NOT_FOUND",
    );
  });

  it("answers 422 without expectedVersion", async () => {
    await expectApiError(await renameAs(fixture.owner, TEAM_IDS.z, { name: "Operations" }), 422, "VALIDATION_FAILED", {
      fieldErrors: { expectedVersion: ["Send the version you last loaded."] },
    });
  });

  it("answers 403 for a Director", async () => {
    await expectApiError(
      await renameAs(fixture.director, TEAM_IDS.x, { name: "Operations", expectedVersion: 1 }),
      403,
      "FORBIDDEN",
    );
    expect(await readTeamRow(TEAM_IDS.x)).toEqual({ name: "Delivery", version: 1 });
  });
});

describe("POST /api/v1/teams/:teamId/members", () => {
  it("adds an active member with one membership row and audit", async () => {
    const body = await expectCommand(
      await addAs(fixture.owner, TEAM_IDS.z, { userId: TEAM_USERS.unassigned, expectedVersion: 1 }),
      200,
    );

    expect(body.team).toEqual({ id: TEAM_IDS.z, name: "Ops", memberCount: 1, isMember: false, version: 2 });
    expect(await readTeamUserIds(TEAM_IDS.z)).toEqual([TEAM_USERS.unassigned]);
    expect(await readLedgerRow(body.mutationId)).toMatchObject({
      action: "team.member_added",
      event_type: "team.member_added",
      resource_id: TEAM_IDS.z,
    });
    const payload = await env.DB.prepare("SELECT payload_json FROM audit_event WHERE mutation_id = ?")
      .bind(body.mutationId)
      .first<{ payload_json: string }>();
    expect(payload?.payload_json).toContain(TEAM_USERS.unassigned);
  });

  it("lets the owner add themself", async () => {
    const body = await expectCommand(
      await addAs(fixture.owner, TEAM_IDS.z, { userId: fixture.owner.userId, expectedVersion: 1 }),
      200,
    );

    expect(body.team.isMember).toBe(true);
  });

  it("replays a committed add without a duplicate-member refusal", async () => {
    const first = await expectCommand(
      await addAs(fixture.owner, TEAM_IDS.z, { userId: TEAM_USERS.unassigned, expectedVersion: 1 }),
      200,
    );

    const replay = await expectCommand(
      await addAs(fixture.owner, TEAM_IDS.z, { userId: TEAM_USERS.unassigned, expectedVersion: 1 }),
      200,
    );

    expect(replay).toEqual(first);
    expect((await countTeamLedger()).memberships).toBe(SEEDED_TEAM_LEDGER.memberships + 1);
  });

  it.each([
    ["a suspended member", TEAM_USERS.suspended],
    ["a removed member", TEAM_USERS.removed],
    ["an unknown user", "team-user-absent"],
  ])("answers 422 for %s and writes nothing", async (_label, userId) => {
    const response = await addAs(fixture.owner, TEAM_IDS.z, { userId, expectedVersion: 1 });

    await expectApiError(response, 422, "VALIDATION_FAILED", { fieldErrors: { userId: [MEMBER_NOT_ACTIVE_MESSAGE] } });
    expect(await countTeamLedger()).toEqual(SEEDED_TEAM_LEDGER);
    expect(await readTeamRow(TEAM_IDS.z)).toEqual({ name: "Ops", version: 1 });
  });

  it("answers 422 for a member already in the team", async () => {
    const response = await addAs(fixture.owner, TEAM_IDS.x, { userId: TEAM_USERS.staff, expectedVersion: 1 });

    await expectApiError(response, 422, "VALIDATION_FAILED", {
      fieldErrors: { userId: [MEMBER_ALREADY_IN_TEAM_MESSAGE] },
    });
    expect(await countTeamLedger()).toEqual(SEEDED_TEAM_LEDGER);
  });

  it("answers 409 for a stale version before reporting an inactive member", async () => {
    const response = await addAs(fixture.owner, TEAM_IDS.z, { userId: TEAM_USERS.suspended, expectedVersion: 5 });

    await expectApiError(response, 409, "VERSION_CONFLICT");
  });

  it("answers 404 for an absent team before reporting an inactive member", async () => {
    const response = await addAs(fixture.owner, "team-absent", { userId: TEAM_USERS.suspended, expectedVersion: 1 });

    await expectApiError(response, 404, "NOT_FOUND");
  });

  it("answers 403 for a CTO", async () => {
    await expectApiError(
      await addAs(fixture.cto, TEAM_IDS.y, { userId: TEAM_USERS.unassigned, expectedVersion: 1 }),
      403,
      "FORBIDDEN",
    );
    expect(await countTeamLedger()).toEqual(SEEDED_TEAM_LEDGER);
  });
});

describe("DELETE /api/v1/teams/:teamId/members/:userId", () => {
  it("removes a member with audit and bumps the version", async () => {
    const body = await expectCommand(
      await removeAs(fixture.owner, TEAM_IDS.x, TEAM_USERS.staff, { expectedVersion: 1 }),
      200,
    );

    expect(body.team).toMatchObject({ id: TEAM_IDS.x, version: 2, memberCount: 2 });
    expect(await readTeamUserIds(TEAM_IDS.x)).toEqual(
      [TEAM_USERS.cto, TEAM_USERS.director, TEAM_USERS.suspended].sort(),
    );
    expect(await readLedgerRow(body.mutationId)).toMatchObject({ action: "team.member_removed" });
  });

  it("removes a suspended member", async () => {
    await expectCommand(await removeAs(fixture.owner, TEAM_IDS.x, TEAM_USERS.suspended, { expectedVersion: 1 }), 200);

    expect(await readTeamUserIds(TEAM_IDS.x)).not.toContain(TEAM_USERS.suspended);
  });

  it("replays a committed removal although the member is no longer in the team", async () => {
    const first = await expectCommand(
      await removeAs(fixture.owner, TEAM_IDS.x, TEAM_USERS.staff, { expectedVersion: 1 }),
      200,
    );

    const replay = await expectCommand(
      await removeAs(fixture.owner, TEAM_IDS.x, TEAM_USERS.staff, { expectedVersion: 1 }),
      200,
    );

    expect(replay).toEqual(first);
    expect((await countTeamLedger()).auditEvents).toBe(1);
  });

  it("answers 422 for a user who is not in the team and writes nothing", async () => {
    const response = await removeAs(fixture.owner, TEAM_IDS.z, TEAM_USERS.staff, { expectedVersion: 1 });

    await expectApiError(response, 422, "VALIDATION_FAILED", { fieldErrors: { userId: [MEMBER_NOT_IN_TEAM_MESSAGE] } });
    expect(await countTeamLedger()).toEqual(SEEDED_TEAM_LEDGER);
    expect(await readTeamRow(TEAM_IDS.z)).toEqual({ name: "Ops", version: 1 });
  });

  it("answers 409 for a stale version and keeps the member", async () => {
    await expectApiError(
      await removeAs(fixture.owner, TEAM_IDS.x, TEAM_USERS.staff, { expectedVersion: 3 }),
      409,
      "VERSION_CONFLICT",
    );
    expect(await readTeamUserIds(TEAM_IDS.x)).toContain(TEAM_USERS.staff);
  });

  it("answers 403 for a Staff caller removing themself", async () => {
    await expectApiError(
      await removeAs(fixture.staff, TEAM_IDS.x, TEAM_USERS.staff, { expectedVersion: 1 }),
      403,
      "FORBIDDEN",
    );
    expect(await readTeamUserIds(TEAM_IDS.x)).toContain(TEAM_USERS.staff);
  });
});

describe("POST /api/v1/teams unknown fields named like Object members", () => {
  it.each([
    ["constructor", JSON.stringify({ name: "Field Ops", constructor: 1 })],
    ["__proto__", withRawProtoKey({ name: "Field Ops" })],
  ])("answers a %s field with 422, not 503, and writes nothing", async (field, bodyText) => {
    await expectUnknownFieldNamed(await createAs(fixture.owner, bodyText), field);
    expect(await countTeamLedger()).toEqual(SEEDED_TEAM_LEDGER);
  });
});
