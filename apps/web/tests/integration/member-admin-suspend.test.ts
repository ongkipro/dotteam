import {
  MEMBER_ADMIN_REASONS,
  memberCommandResponseSchema,
} from "@dotteam/shared/contracts/member-admin";
import { TEAM_REMOVAL_OWNER_REASON } from "@dotteam/shared/contracts/teams";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MEMBER_OPERATIONS } from "../../src/lib/offboarding/member-commands";
import { UNKNOWN_FIELD_MESSAGE } from "../../src/lib/projects/project-create";
import { removalRefusalMessage } from "../../src/lib/teams/team-commands";
import { expectApiError } from "../helpers/api-envelope";
import { getApi, postJson } from "../helpers/auth-fixtures";
import {
  MA_TEAMS,
  MA_USERS,
  countUserAccessRows,
  insertMemberAdminProjects,
  issueRecoveryToken,
  memberAdminApi,
  memberRowId,
  nextMemberAdminIp,
  readMemberAdminProjects,
  readMemberRow,
  redeemRecoveryToken,
  resetMemberAdminRows,
  setupMemberAdminFixture,
  signInMember,
  snapshotMemberAdminTables,
  type MemberAdminFixture,
} from "../helpers/member-admin-fixture";

// TASK-051 suspension and reinstatement (AC-02, DEC-004, docs/spec/09 Batch 01
// rules): one guarded composite sets `suspended`, deletes the member's
// sessions and pending reset rows in the same batch, flags every open owned
// project `needs_owner` and moves `active` ones to `on_hold`. Reinstatement
// clears the flag where the member still owns the project; the lifecycle stays.

let fixture: MemberAdminFixture;

beforeAll(async () => {
  fixture = await setupMemberAdminFixture();
});

beforeEach(async () => {
  await resetMemberAdminRows(fixture);
});

function suspend(userId: string, body: unknown, key = "suspend-1", cookie = fixture.ownerCookie) {
  return memberAdminApi(cookie, `/api/v1/members/${userId}/suspend`, { body, idempotencyKey: key });
}

function reinstate(userId: string, expectedVersion: number, key = "reinstate-1") {
  return memberAdminApi(fixture.ownerCookie, `/api/v1/members/${userId}/reinstate`, {
    body: { expectedVersion },
    idempotencyKey: key,
  });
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

async function seedDirectorProjects(): Promise<void> {
  await insertMemberAdminProjects(
    [
      { id: "p-active", name: "Atlas", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "active" },
      { id: "p-draft", name: "Borealis", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x] },
      { id: "p-hold", name: "Cirrus", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "on_hold" },
      { id: "p-done", name: "Done", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "completed" },
      { id: "p-other", name: "Elsewhere", ownerUserId: MA_USERS.cto, teamIds: [MA_TEAMS.x], lifecycle: "active" },
    ],
    fixture.ownerUserId,
  );
}

describe("suspend a member", () => {
  it("suspends, revokes every session and reset link, and flags owned open projects", async () => {
    await seedDirectorProjects();
    const directorCookie = await signInMember(MA_USERS.director);
    await signInMember(MA_USERS.director);
    const bystanderCookie = await signInMember(MA_USERS.bystander);
    const resetToken = await issueRecoveryToken(fixture.ownerCookie, MA_USERS.director);
    await issueRecoveryToken(fixture.ownerCookie, MA_USERS.bystander);
    expect(await countUserAccessRows(MA_USERS.director)).toEqual({ sessions: 2, resetRows: 1, teamMemberships: 1 });
    expect((await getApi("/api/v1/me", directorCookie)).status).toBe(200);

    const response = await suspend(MA_USERS.director, { reason: "  Lost laptop  ", expectedVersion: 1 });

    expect(response.status).toBe(200);
    const body = memberCommandResponseSchema.parse(await response.json());
    expect(body).toMatchObject({
      member: { id: MA_USERS.director, role: "director", status: "suspended", version: 2, teamIds: [MA_TEAMS.x] },
      version: 2,
    });
    expect(body.projects).toEqual([
      { id: "p-active", version: 2 },
      { id: "p-draft", version: 2 },
      { id: "p-hold", version: 2 },
    ]);
    expect(await readMemberAdminProjects()).toEqual([
      { id: "p-active", owner_user_id: MA_USERS.director, needs_owner: 1, lifecycle: "on_hold", version: 2 },
      { id: "p-done", owner_user_id: MA_USERS.director, needs_owner: 0, lifecycle: "completed", version: 1 },
      { id: "p-draft", owner_user_id: MA_USERS.director, needs_owner: 1, lifecycle: "draft", version: 2 },
      { id: "p-hold", owner_user_id: MA_USERS.director, needs_owner: 1, lifecycle: "on_hold", version: 2 },
      { id: "p-other", owner_user_id: MA_USERS.cto, needs_owner: 0, lifecycle: "active", version: 1 },
    ]);
    // Sessions and reset rows are gone; team membership and invitations stay.
    expect(await countUserAccessRows(MA_USERS.director)).toEqual({ sessions: 0, resetRows: 0, teamMemberships: 1 });
    expect(await countUserAccessRows(MA_USERS.bystander)).toEqual({ sessions: 1, resetRows: 1, teamMemberships: 1 });
    expect((await getApi("/api/v1/me", bystanderCookie)).status).toBe(200);

    const audits = await env.DB.prepare(
      "SELECT resource_type, resource_id, action, payload_json FROM audit_event WHERE action = ? ORDER BY resource_type, resource_id",
    )
      .bind(MEMBER_OPERATIONS.suspended)
      .all<{ resource_type: string; resource_id: string; action: string; payload_json: string }>();
    expect(audits.results.map((row) => [row.resource_type, row.resource_id, row.action])).toEqual([
      ["member", memberRowId(MA_USERS.director), MEMBER_OPERATIONS.suspended],
      ["project", "p-active", MEMBER_OPERATIONS.suspended],
      ["project", "p-draft", MEMBER_OPERATIONS.suspended],
      ["project", "p-hold", MEMBER_OPERATIONS.suspended],
    ]);
    for (const row of audits.results) {
      expect(JSON.parse(row.payload_json)).toMatchObject({ reason: "Lost laptop" });
    }
    const outbox = await env.DB.prepare("SELECT payload_json FROM outbox_event").all<{ payload_json: string }>();
    expect(outbox.results).toHaveLength(4);
    expect(outbox.results.every((row) => !row.payload_json.includes("Lost laptop"))).toBe(true);

    // The next request on every protected surface fails with the old cookie.
    await expectApiError(await getApi("/api/v1/me", directorCookie), 401, "AUTH_REQUIRED");
    await expectApiError(await getApi("/files/any-file", directorCookie), 401, "AUTH_REQUIRED");
    expect((await getApi("/api/auth/list-sessions", directorCookie)).status).toBe(401);
    const session = await getApi("/api/auth/get-session", directorCookie);
    expect(session.status).toBe(200);
    expect(await session.json()).toBeNull();
    expect(
      (await postJson("/api/auth/update-user", { name: "Changed" }, { ip: nextMemberAdminIp(), cookie: directorCookie }))
        .status,
    ).toBe(401);
    expect(await countUserAccessRows(MA_USERS.director)).toEqual({ sessions: 0, resetRows: 0, teamMemberships: 1 });

    // The earlier reset link no longer redeems; another user's link row stays.
    const redeemed = await redeemRecoveryToken(resetToken);
    expect(redeemed.status).toBe(400);
    expect(await redeemed.json()).toMatchObject({ code: "INVALID_TOKEN" });
    expect(await countUserAccessRows(MA_USERS.bystander)).toEqual({ sessions: 1, resetRows: 1, teamMemberships: 1 });
  });

  it("suspends a member who owns no project with a one-step composite", async () => {
    const response = await suspend(MA_USERS.staff, { reason: "Contract paused", expectedVersion: 1 });

    expect(response.status).toBe(200);
    expect(memberCommandResponseSchema.parse(await response.json()).projects).toEqual([]);
    expect(await readMemberRow(MA_USERS.staff)).toEqual({ role: "staff", status: "suspended", version: 2 });
  });

  it("replays a committed suspension after its projects changed version, and rejects another reason", async () => {
    await seedDirectorProjects();
    const first = await suspend(MA_USERS.director, { reason: "Lost laptop", expectedVersion: 1 });
    expect(first.status).toBe(200);
    const firstBody: unknown = await first.json();
    const after = await snapshotMemberAdminTables();

    const replay = await suspend(MA_USERS.director, { reason: "Lost laptop", expectedVersion: 1 });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(firstBody);
    expect(await snapshotMemberAdminTables()).toEqual(after);

    await expectApiError(
      await suspend(MA_USERS.director, { reason: "Another reason", expectedVersion: 1 }),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    await expectApiError(
      await suspend(MA_USERS.staff, { reason: "Lost laptop", expectedVersion: 1 }),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    expect(await snapshotMemberAdminTables()).toEqual(after);
  });

  it("refuses a replay with 403 once the caller is no longer the owner, writing nothing", async () => {
    await seedDirectorProjects();
    const request = { reason: "Lost laptop", expectedVersion: 1 };
    const first = await suspend(MA_USERS.director, request);
    expect(first.status).toBe(200);
    const firstBody: unknown = await first.json();
    const after = await snapshotMemberAdminTables();
    await env.DB.prepare("UPDATE member SET role = 'director' WHERE user_id = ?").bind(fixture.ownerUserId).run();
    const demoted = await snapshotMemberAdminTables();

    // Authority is re-read before the stored receipt, so the replay is refused.
    await expectApiError(await suspend(MA_USERS.director, request), 403, "FORBIDDEN");
    expect(await snapshotMemberAdminTables()).toEqual(demoted);

    // Control: restored to `owner`, the same key replays the stored response.
    await env.DB.prepare("UPDATE member SET role = 'owner' WHERE user_id = ?").bind(fixture.ownerUserId).run();
    const replay = await suspend(MA_USERS.director, request);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(firstBody);
    expect(await snapshotMemberAdminTables()).toEqual(after);
  });

  it("refuses a second suspension with a new key as a rejected transition", async () => {
    expect((await suspend(MA_USERS.staff, { reason: "First", expectedVersion: 1 })).status).toBe(200);
    const before = await snapshotMemberAdminTables();

    await expectApiError(
      await suspend(MA_USERS.staff, { reason: "Again", expectedVersion: 2 }, "suspend-2"),
      422,
      "TRANSITION_REJECTED",
      { reason: MEMBER_ADMIN_REASONS.memberNotActive },
    );
    await expectApiError(
      await suspend(MA_USERS.staff, { reason: "Again", expectedVersion: 1 }, "suspend-3"),
      409,
      "VERSION_CONFLICT",
    );
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it.each([
    ["a missing reason", { expectedVersion: 1 }, { reason: ["Enter a reason."] }],
    ["a blank reason", { reason: "   ", expectedVersion: 1 }, { reason: ["Enter a reason."] }],
    ["a missing version", { reason: "Lost laptop" }, { expectedVersion: ["Send the version you last loaded."] }],
    ["an unknown field", { reason: "x", expectedVersion: 1, status: "active" }, { status: ["This field is not accepted."] }],
  ] as [string, unknown, Record<string, string[]>][])("refuses %s with 422 and writes nothing", async (_label, body, fieldErrors) => {
    const before = await snapshotMemberAdminTables();
    await expectApiError(await suspend(MA_USERS.staff, body), 422, "VALIDATION_FAILED", { fieldErrors });
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it("requires an Idempotency-Key", async () => {
    const response = await memberAdminApi(fixture.ownerCookie, `/api/v1/members/${MA_USERS.staff}/suspend`, {
      body: { reason: "x", expectedVersion: 1 },
    });
    await expectApiError(response, 422, "VALIDATION_FAILED", {
      fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] },
    });
  });

  it("answers 404 for the owner membership and for an unknown user, and 403 for a non-owner", async () => {
    const ctoCookie = await signInMember(MA_USERS.cto);
    const before = await snapshotMemberAdminTables();
    await expectApiError(await suspend(fixture.ownerUserId, { reason: "x", expectedVersion: 1 }), 404, "NOT_FOUND");
    await expectApiError(await suspend("ma-user-absent", { reason: "x", expectedVersion: 1 }), 404, "NOT_FOUND");
    await expectApiError(
      await suspend(MA_USERS.staff, { reason: "x", expectedVersion: 1 }, "suspend-cto", ctoCookie),
      403,
      "FORBIDDEN",
    );
    // Authority is checked before the target is looked up.
    await expectApiError(
      await suspend(fixture.ownerUserId, { reason: "x", expectedVersion: 1 }, "suspend-cto-2", ctoCookie),
      403,
      "FORBIDDEN",
    );
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it("keeps a suspended Director in the only participating team of a project they own (L2-03)", async () => {
    await insertMemberAdminProjects(
      [{ id: "p-atlas", name: "Atlas", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "active" }],
      fixture.ownerUserId,
    );
    expect((await suspend(MA_USERS.director, { reason: "Investigation", expectedVersion: 1 })).status).toBe(200);

    const removal = await memberAdminApi(
      fixture.ownerCookie,
      `/api/v1/teams/${MA_TEAMS.x}/members/${MA_USERS.director}`,
      { method: "DELETE", body: { expectedVersion: 1 }, idempotencyKey: "team-remove-1" },
    );

    await expectApiError(removal, 422, "VALIDATION_FAILED", {
      fieldErrors: { userId: [removalRefusalMessage(["Atlas"])] },
      reason: TEAM_REMOVAL_OWNER_REASON,
    });
    expect(await countUserAccessRows(MA_USERS.director)).toMatchObject({ teamMemberships: 1 });
  });
});

describe("reinstate a member", () => {
  it("reactivates, clears needs_owner where still owner, keeps the lifecycle and old reset links dead", async () => {
    await seedDirectorProjects();
    const resetToken = await issueRecoveryToken(fixture.ownerCookie, MA_USERS.director);
    expect((await suspend(MA_USERS.director, { reason: "Lost laptop", expectedVersion: 1 })).status).toBe(200);
    // One flagged project changed hands meanwhile; the reinstatement leaves it alone.
    const reassigned = await memberAdminApi(fixture.ownerCookie, "/api/v1/projects/p-hold/owner", {
      method: "PUT",
      body: { ownerUserId: MA_USERS.cto, expectedVersion: 2 },
      idempotencyKey: "reassign-1",
    });
    expect(reassigned.status).toBe(200);

    const response = await reinstate(MA_USERS.director, 2);

    expect(response.status).toBe(200);
    const body = memberCommandResponseSchema.parse(await response.json());
    expect(body.member).toMatchObject({ status: "active", version: 3 });
    expect(body.projects).toEqual([
      { id: "p-active", version: 3 },
      { id: "p-draft", version: 3 },
    ]);
    expect(await readMemberAdminProjects()).toEqual([
      { id: "p-active", owner_user_id: MA_USERS.director, needs_owner: 0, lifecycle: "on_hold", version: 3 },
      { id: "p-done", owner_user_id: MA_USERS.director, needs_owner: 0, lifecycle: "completed", version: 1 },
      { id: "p-draft", owner_user_id: MA_USERS.director, needs_owner: 0, lifecycle: "draft", version: 3 },
      { id: "p-hold", owner_user_id: MA_USERS.cto, needs_owner: 0, lifecycle: "on_hold", version: 3 },
      { id: "p-other", owner_user_id: MA_USERS.cto, needs_owner: 0, lifecycle: "active", version: 1 },
    ]);
    // Access needs a fresh sign-in; the reset link deleted at suspension stays dead.
    expect(await countUserAccessRows(MA_USERS.director)).toEqual({ sessions: 0, resetRows: 0, teamMemberships: 1 });
    expect((await redeemRecoveryToken(resetToken)).status).toBe(400);
    expect((await getApi("/api/v1/me", await signInMember(MA_USERS.director))).status).toBe(200);
  });

  it("refuses to reinstate an active member and a removed one", async () => {
    await expectApiError(await reinstate(MA_USERS.staff, 1), 422, "TRANSITION_REJECTED", {
      reason: MEMBER_ADMIN_REASONS.memberNotSuspended,
    });
    await env.DB.prepare("UPDATE member SET status = 'removed' WHERE user_id = ?").bind(MA_USERS.staff).run();
    await expectApiError(await reinstate(MA_USERS.staff, 1, "reinstate-2"), 422, "TRANSITION_REJECTED", {
      reason: MEMBER_ADMIN_REASONS.memberRemoved,
    });
  });
});

describe("suspend unknown fields named like Object members", () => {
  const SUSPEND = { reason: "Lost laptop", expectedVersion: 1 };

  it.each([
    ["constructor", JSON.stringify({ ...SUSPEND, constructor: 1 })],
    ["__proto__", withRawProtoKey(SUSPEND)],
  ])("answers a %s field with 422, not 503, and writes nothing", async (field, bodyText) => {
    const before = await snapshotMemberAdminTables();
    await expectUnknownFieldNamed(await suspend(MA_USERS.staff, bodyText), field);
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });
});
