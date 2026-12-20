import {
  MEMBER_ADMIN_REASONS,
  MEMBER_OWNED_PROJECTS_MAX,
  memberCommandResponseSchema,
} from "@dotteam/shared/contracts/member-admin";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  MEMBER_OPERATIONS,
  ROLE_UNCHANGED_MESSAGE,
  TOO_MANY_OWNED_PROJECTS_MESSAGE,
  TRANSFERS_NOT_EXPECTED_MESSAGE,
  TRANSFER_TO_TARGET_MESSAGE,
  TRANSFER_UNKNOWN_PROJECT_MESSAGE,
  transferRequiredMessage,
} from "../../src/lib/offboarding/member-commands";
import { expectApiError } from "../helpers/api-envelope";
import { getApi, postJson } from "../helpers/auth-fixtures";
import { sendFileRequest, sendUpload, syntheticPng, type UploadedFileBody } from "../helpers/files-fixtures";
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

// TASK-051 removal and role change (AC-02, DEC-004, DEC-020, docs/spec/09
// Batch 01 rules): removal is terminal, deletes sessions, reset rows and team
// memberships, and needs one eligible transfer per open owned project; closed
// projects keep their historical owner. A demotion to Staff transfers the
// same way. The `owner` membership is never a target.

let fixture: MemberAdminFixture;

beforeAll(async () => {
  fixture = await setupMemberAdminFixture();
});

beforeEach(async () => {
  await resetMemberAdminRows(fixture);
});

function remove(userId: string, body: unknown, key = "remove-1", cookie = fixture.ownerCookie) {
  return memberAdminApi(cookie, `/api/v1/members/${userId}/remove`, { body, idempotencyKey: key });
}

function changeRole(userId: string, body: unknown, key = "role-1", cookie = fixture.ownerCookie) {
  return memberAdminApi(cookie, `/api/v1/members/${userId}/role`, { method: "PUT", body, idempotencyKey: key });
}

async function seedDirectorProjects(): Promise<void> {
  await insertMemberAdminProjects(
    [
      { id: "p-active", name: "Atlas", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "active" },
      { id: "p-draft", name: "Borealis", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x] },
      { id: "p-done", name: "Done", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "completed" },
      { id: "p-gone", name: "Gone", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "canceled" },
    ],
    fixture.ownerUserId,
  );
}

const FULL_TRANSFERS = [
  { projectId: "p-draft", ownerUserId: MA_USERS.cto, expectedVersion: 1 },
  { projectId: "p-active", ownerUserId: "OWNER", expectedVersion: 1 },
];

function transfers(ownerUserId: string) {
  return FULL_TRANSFERS.map((transfer) =>
    transfer.ownerUserId === "OWNER" ? { ...transfer, ownerUserId } : transfer,
  );
}

describe("remove a member", () => {
  it("removes, transfers every open project, and revokes sessions, reset links and team memberships", async () => {
    await seedDirectorProjects();
    const directorCookie = await signInMember(MA_USERS.director);
    const resetToken = await issueRecoveryToken(fixture.ownerCookie, MA_USERS.director);
    const bystanderCookie = await signInMember(MA_USERS.bystander);
    await issueRecoveryToken(fixture.ownerCookie, MA_USERS.bystander);
    // A private file the member can download before the removal: their own
    // upload, since TASK-058 serves an unattached file only to its creator and
    // the owner (the owner's unattached file is hidden from the Director).
    const uploaded = await sendUpload({ cookie: directorCookie, filename: "brief.png", body: syntheticPng() });
    expect(uploaded.status).toBe(201);
    const { file } = (await uploaded.json()) as UploadedFileBody;
    expect((await sendFileRequest("GET", `/files/${file.id}`, directorCookie)).status).toBe(200);
    const ownerUpload = await sendUpload({ cookie: fixture.ownerCookie, filename: "owner.png", body: syntheticPng() });
    expect(ownerUpload.status).toBe(201);
    const { file: ownerFile } = (await ownerUpload.json()) as UploadedFileBody;
    await expectApiError(await sendFileRequest("GET", `/files/${ownerFile.id}`, directorCookie), 404, "NOT_FOUND");
    const bystanderUpload = await sendUpload({ cookie: bystanderCookie, filename: "notes.png", body: syntheticPng() });
    expect(bystanderUpload.status).toBe(201);
    const { file: bystanderFile } = (await bystanderUpload.json()) as UploadedFileBody;
    expect((await getApi("/api/auth/list-sessions", directorCookie)).status).toBe(200);

    const response = await remove(MA_USERS.director, {
      reason: "Left the company",
      expectedVersion: 1,
      transfers: transfers(fixture.ownerUserId),
    });

    expect(response.status).toBe(200);
    const body = memberCommandResponseSchema.parse(await response.json());
    expect(body.member).toMatchObject({ id: MA_USERS.director, status: "removed", version: 2, teamIds: [] });
    expect(body.projects).toEqual([
      { id: "p-active", version: 2 },
      { id: "p-draft", version: 2 },
    ]);
    expect(await readMemberAdminProjects()).toEqual([
      { id: "p-active", owner_user_id: fixture.ownerUserId, needs_owner: 0, lifecycle: "active", version: 2 },
      { id: "p-done", owner_user_id: MA_USERS.director, needs_owner: 0, lifecycle: "completed", version: 1 },
      { id: "p-draft", owner_user_id: MA_USERS.cto, needs_owner: 0, lifecycle: "draft", version: 2 },
      { id: "p-gone", owner_user_id: MA_USERS.director, needs_owner: 0, lifecycle: "canceled", version: 1 },
    ]);
    expect(await countUserAccessRows(MA_USERS.director)).toEqual({ sessions: 0, resetRows: 0, teamMemberships: 0 });
    expect(await countUserAccessRows(MA_USERS.bystander)).toEqual({ sessions: 1, resetRows: 1, teamMemberships: 1 });
    expect((await getApi("/api/v1/me", bystanderCookie)).status).toBe(200);
    // The next request on every protected surface fails with the old cookie.
    await expectApiError(await getApi("/api/v1/me", directorCookie), 401, "AUTH_REQUIRED");
    await expectApiError(await sendFileRequest("GET", `/files/${file.id}`, directorCookie), 401, "AUTH_REQUIRED");
    expect((await sendFileRequest("GET", `/files/${bystanderFile.id}`, bystanderCookie)).status).toBe(200);
    expect((await getApi("/api/auth/list-sessions", directorCookie)).status).toBe(401);
    const session = await getApi("/api/auth/get-session", directorCookie);
    expect(session.status).toBe(200);
    expect(await session.json()).toBeNull();
    expect(
      (await postJson("/api/auth/update-user", { name: "Changed" }, { ip: nextMemberAdminIp(), cookie: directorCookie }))
        .status,
    ).toBe(401);
    expect(await countUserAccessRows(MA_USERS.director)).toEqual({ sessions: 0, resetRows: 0, teamMemberships: 0 });
    const redeemed = await redeemRecoveryToken(resetToken);
    expect(redeemed.status).toBe(400);
    expect(await redeemed.json()).toMatchObject({ code: "INVALID_TOKEN" });

    const audit = await env.DB.prepare(
      "SELECT resource_type, resource_id, payload_json FROM audit_event WHERE action = ? ORDER BY resource_type, resource_id",
    )
      .bind(MEMBER_OPERATIONS.removed)
      .all<{ resource_type: string; resource_id: string; payload_json: string }>();
    expect(audit.results.map((row) => [row.resource_type, row.resource_id])).toEqual([
      ["member", memberRowId(MA_USERS.director)],
      ["project", "p-active"],
      ["project", "p-draft"],
    ]);
    expect(JSON.parse(audit.results[0]?.payload_json ?? "{}")).toMatchObject({ reason: "Left the company" });
  });

  it("replays the same removal in another transfer order and refuses a terminal re-removal", async () => {
    await seedDirectorProjects();
    const request = { reason: "Left", expectedVersion: 1, transfers: transfers(fixture.ownerUserId) };
    const first = await remove(MA_USERS.director, request);
    expect(first.status).toBe(200);
    const firstBody: unknown = await first.json();
    const after = await snapshotMemberAdminTables();

    const replay = await remove(MA_USERS.director, { ...request, transfers: request.transfers.toReversed() });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(firstBody);

    await expectApiError(
      await remove(MA_USERS.director, { reason: "Left", expectedVersion: 2 }, "remove-2"),
      422,
      "TRANSITION_REJECTED",
      { reason: MEMBER_ADMIN_REASONS.memberRemoved },
    );
    expect(await snapshotMemberAdminTables()).toEqual(after);
  });

  it("removes a suspended member who owns no open project", async () => {
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(MA_USERS.staff).run();

    const response = await remove(MA_USERS.staff, { reason: "Ended", expectedVersion: 1 });

    expect(response.status).toBe(200);
    expect(await readMemberRow(MA_USERS.staff)).toEqual({ role: "staff", status: "removed", version: 2 });
    expect(await countUserAccessRows(MA_USERS.staff)).toEqual({ sessions: 0, resetRows: 0, teamMemberships: 0 });
  });

  it("refuses a removal that leaves an open project without a transfer, naming it", async () => {
    await seedDirectorProjects();
    const before = await snapshotMemberAdminTables();

    await expectApiError(
      await remove(MA_USERS.director, {
        reason: "Left",
        expectedVersion: 1,
        transfers: [{ projectId: "p-draft", ownerUserId: MA_USERS.cto, expectedVersion: 1 }],
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { transfers: [transferRequiredMessage(["Atlas"])] }, reason: MEMBER_ADMIN_REASONS.transferRequired },
    );
    await expectApiError(
      await remove(MA_USERS.director, { reason: "Left", expectedVersion: 1 }, "remove-2"),
      422,
      "VALIDATION_FAILED",
      {
        fieldErrors: { transfers: [transferRequiredMessage(["Atlas", "Borealis"])] },
        reason: MEMBER_ADMIN_REASONS.transferRequired,
      },
    );
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it.each([
    ["a closed project", { projectId: "p-done", ownerUserId: MA_USERS.cto, expectedVersion: 1 }, TRANSFER_UNKNOWN_PROJECT_MESSAGE],
    ["another member's project", { projectId: "p-other", ownerUserId: MA_USERS.cto, expectedVersion: 1 }, TRANSFER_UNKNOWN_PROJECT_MESSAGE],
    ["a transfer to the member", { projectId: "p-active", ownerUserId: MA_USERS.director, expectedVersion: 1 }, TRANSFER_TO_TARGET_MESSAGE],
  ] as const)("refuses %s as a transfer", async (_label, transfer, message) => {
    await seedDirectorProjects();
    await insertMemberAdminProjects(
      [{ id: "p-other", name: "Other", ownerUserId: MA_USERS.cto, teamIds: [MA_TEAMS.x] }],
      fixture.ownerUserId,
    );
    const before = await snapshotMemberAdminTables();

    await expectApiError(
      await remove(MA_USERS.director, {
        reason: "Left",
        expectedVersion: 1,
        transfers: [...transfers(fixture.ownerUserId).filter((item) => item.projectId !== transfer.projectId), transfer],
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { transfers: [message] } },
    );
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it.each([
    ["a Staff member", MA_USERS.staff, "The accountable owner must be the owner, a Director or a CTO."],
    ["a leader outside the participating teams", MA_USERS.leaderY, "The accountable owner must belong to a team participating in the project."],
    ["an unknown user", "ma-user-absent", "The accountable owner must be an active member."],
  ] as const)("rolls the whole removal back when a new owner is %s", async (_label, ownerUserId, message) => {
    await seedDirectorProjects();
    // Team Y participates in a project, just not in the transferred one.
    await insertMemberAdminProjects(
      [{ id: "p-yonder", name: "Yonder", ownerUserId: MA_USERS.leaderY, teamIds: [MA_TEAMS.y] }],
      fixture.ownerUserId,
    );
    const before = await snapshotMemberAdminTables();

    await expectApiError(
      await remove(MA_USERS.director, {
        reason: "Left",
        expectedVersion: 1,
        transfers: [
          { projectId: "p-draft", ownerUserId: MA_USERS.cto, expectedVersion: 1 },
          { projectId: "p-active", ownerUserId, expectedVersion: 1 },
        ],
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { transfers: [`Atlas: ${message}`] } },
    );
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it("answers 409 for a stale project version and rolls back", async () => {
    await seedDirectorProjects();
    const before = await snapshotMemberAdminTables();

    await expectApiError(
      await remove(MA_USERS.director, {
        reason: "Left",
        expectedVersion: 1,
        transfers: [
          { projectId: "p-draft", ownerUserId: MA_USERS.cto, expectedVersion: 1 },
          { projectId: "p-active", ownerUserId: fixture.ownerUserId, expectedVersion: 7 },
        ],
      }),
      409,
      "VERSION_CONFLICT",
      { reason: MEMBER_ADMIN_REASONS.ownedProjectsChanged },
    );
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it("refuses removal of a member who owns more open projects than one command transfers", async () => {
    await insertMemberAdminProjects(
      Array.from({ length: MEMBER_OWNED_PROJECTS_MAX + 1 }, (_, index) => ({
        id: `p-many-${String(index).padStart(2, "0")}`,
        name: `Many ${String(index).padStart(2, "0")}`,
        ownerUserId: MA_USERS.director,
        teamIds: [MA_TEAMS.x],
      })),
      fixture.ownerUserId,
    );
    const before = await snapshotMemberAdminTables();

    await expectApiError(
      await remove(MA_USERS.director, { reason: "Left", expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      {
        fieldErrors: { transfers: [TOO_MANY_OWNED_PROJECTS_MESSAGE] },
        reason: MEMBER_ADMIN_REASONS.tooManyOwnedProjects,
      },
    );
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it("answers 404 for the owner membership and 403 for a Director caller", async () => {
    const directorCookie = await signInMember(MA_USERS.director);
    const before = await snapshotMemberAdminTables();
    await expectApiError(await remove(fixture.ownerUserId, { reason: "x", expectedVersion: 1 }), 404, "NOT_FOUND");
    await expectApiError(
      await remove(MA_USERS.staff, { reason: "x", expectedVersion: 1 }, "remove-d", directorCookie),
      403,
      "FORBIDDEN",
    );
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });
});

describe("transferRequiredMessage", () => {
  it("names up to ten projects and counts the rest", () => {
    expect(transferRequiredMessage(["Atlas"])).toBe("Choose a new owner for every open project this member owns: Atlas.");
    const names = Array.from({ length: 12 }, (_, index) => `P${index}`);
    expect(transferRequiredMessage(names)).toBe(
      "Choose a new owner for every open project this member owns: P0, P1, P2, P3, P4, P5, P6, P7, P8, P9 and 2 more.",
    );
    expect(transferRequiredMessage([])).toBe("Choose a new owner for every open project this member owns.");
  });
});

describe("change a member's role", () => {
  it("promotes Staff to CTO with no transfer", async () => {
    const staffCookie = await signInMember(MA_USERS.staff);

    const response = await changeRole(MA_USERS.staff, { role: "cto", expectedVersion: 1 });

    expect(response.status).toBe(200);
    const body = memberCommandResponseSchema.parse(await response.json());
    expect(body).toMatchObject({ member: { role: "cto", status: "active", version: 2 }, projects: [] });
    // The role is read from D1 on the next request; the session stays.
    const me = await getApi("/api/v1/me", staffCookie);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ membership: { role: "cto" } });
  });

  it("demotes a project-owning Director to Staff with transfers, keeping team memberships and sessions", async () => {
    await seedDirectorProjects();
    const directorCookie = await signInMember(MA_USERS.director);

    const response = await changeRole(MA_USERS.director, {
      role: "staff",
      expectedVersion: 1,
      transfers: transfers(fixture.ownerUserId),
    });

    expect(response.status).toBe(200);
    expect(memberCommandResponseSchema.parse(await response.json()).member).toMatchObject({
      role: "staff",
      teamIds: [MA_TEAMS.x],
    });
    expect((await readMemberAdminProjects()).map((row) => [row.id, row.owner_user_id])).toEqual([
      ["p-active", fixture.ownerUserId],
      ["p-done", MA_USERS.director],
      ["p-draft", MA_USERS.cto],
      ["p-gone", MA_USERS.director],
    ]);
    expect(await countUserAccessRows(MA_USERS.director)).toMatchObject({ sessions: 1, teamMemberships: 1 });
    expect(await (await getApi("/api/v1/me", directorCookie)).json()).toMatchObject({ membership: { role: "staff" } });
  });

  it("refuses a demotion to Staff without every transfer", async () => {
    await seedDirectorProjects();
    const before = await snapshotMemberAdminTables();
    await expectApiError(await changeRole(MA_USERS.director, { role: "staff", expectedVersion: 1 }), 422, "VALIDATION_FAILED", {
      fieldErrors: { transfers: [transferRequiredMessage(["Atlas", "Borealis"])] },
      reason: MEMBER_ADMIN_REASONS.transferRequired,
    });
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it("lets a Director become a CTO while keeping owned projects", async () => {
    await seedDirectorProjects();
    const response = await changeRole(MA_USERS.director, { role: "cto", expectedVersion: 1 });
    expect(response.status).toBe(200);
    expect((await readMemberAdminProjects()).filter((row) => row.owner_user_id === MA_USERS.director)).toHaveLength(4);
  });

  it.each([
    ["the owner role", { role: "owner", expectedVersion: 1 }, { role: ["Choose Director, CTO or Staff."] }],
    ["the same role", { role: "staff", expectedVersion: 1 }, { role: [ROLE_UNCHANGED_MESSAGE] }],
    [
      "transfers on a non-Staff role",
      { role: "cto", expectedVersion: 1, transfers: [{ projectId: "p-x", ownerUserId: "u", expectedVersion: 1 }] },
      { transfers: [TRANSFERS_NOT_EXPECTED_MESSAGE] },
    ],
  ] as [string, unknown, Record<string, string[]>][])("refuses %s", async (_label, body, fieldErrors) => {
    const before = await snapshotMemberAdminTables();
    await expectApiError(await changeRole(MA_USERS.staff, body), 422, "VALIDATION_FAILED", { fieldErrors });
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it("refuses a role change for a suspended member and the owner membership", async () => {
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(MA_USERS.staff).run();
    await expectApiError(await changeRole(MA_USERS.staff, { role: "cto", expectedVersion: 1 }), 422, "TRANSITION_REJECTED", {
      reason: MEMBER_ADMIN_REASONS.memberNotActive,
    });
    await expectApiError(
      await changeRole(fixture.ownerUserId, { role: "director", expectedVersion: 1 }, "role-2"),
      404,
      "NOT_FOUND",
    );
  });

  it("answers 403 for a CTO caller", async () => {
    const ctoCookie = await signInMember(MA_USERS.cto);
    await expectApiError(
      await changeRole(MA_USERS.staff, { role: "director", expectedVersion: 1 }, "role-cto", ctoCookie),
      403,
      "FORBIDDEN",
    );
    expect(await readMemberRow(MA_USERS.staff)).toEqual({ role: "staff", status: "active", version: 1 });
  });
});
