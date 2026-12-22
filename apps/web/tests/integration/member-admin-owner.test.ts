import {
  MEMBER_ADMIN_REASONS,
  MEMBER_OWNED_PROJECTS_MAX,
  memberOwnedProjectsResponseSchema,
  reassignProjectOwnerResponseSchema,
} from "@dotteam/shared/contracts/member-admin";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { removeMember, suspendMember, transferRequiredMessage } from "../../src/lib/offboarding/member-commands";
import {
  PROJECT_OWNER_REASSIGNED_OPERATION,
  reassignProjectOwner,
} from "../../src/lib/offboarding/owner-reassignment";
import { expectApiError } from "../helpers/api-envelope";
import {
  MA_TEAMS,
  MA_USERS,
  insertMemberAdminProjects,
  memberAdminApi,
  readMemberAdminProjects,
  resetMemberAdminRows,
  setupMemberAdminFixture,
  signInMember,
  snapshotMemberAdminTables,
  type MemberAdminFixture,
} from "../helpers/member-admin-fixture";

// TASK-051 owned-projects read, project owner reassignment, and the
// read-then-batch races of member commands: a project created for or
// reassigned to the member, or a new owner who loses eligibility, between the
// service's reads and its guarded batch rolls the whole command back.

let fixture: MemberAdminFixture;

beforeAll(async () => {
  fixture = await setupMemberAdminFixture();
});

beforeEach(async () => {
  await resetMemberAdminRows(fixture);
});

/**
 * `env.DB` whose first write `batch` (one that carries an UPDATE, the guarded
 * root write) first runs `race`, standing in for a concurrent writer between
 * a service's reads and guard pre-check and its guarded write batch.
 */
function racingD1(race: () => Promise<unknown>): D1Database {
  const realStatement = new WeakMap<object, D1PreparedStatement>();
  const statementSql = new WeakMap<object, string>();
  const tag = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const tagged = new Proxy(statement, {
      get(target, property) {
        if (property === "bind") {
          return (...values: unknown[]) => tag(target.bind(...values), sql);
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    realStatement.set(tagged, statement);
    statementSql.set(tagged, sql);
    return tagged;
  };
  let raced = false;
  return new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") {
        return (sql: string) => tag(target.prepare(sql), sql);
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (!raced && statements.some((statement) => /^\s*UPDATE\b/i.test(statementSql.get(statement) ?? ""))) {
            raced = true;
            await race();
          }
          return target.batch(statements.map((statement) => realStatement.get(statement) ?? statement));
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

function ownedProjects(userId: string, cookie = fixture.ownerCookie) {
  return memberAdminApi(cookie, `/api/v1/members/${userId}/owned-projects`);
}

function reassign(projectId: string, body: unknown, key = "reassign-1", cookie = fixture.ownerCookie) {
  return memberAdminApi(cookie, `/api/v1/projects/${projectId}/owner`, { method: "PUT", body, idempotencyKey: key });
}

describe("GET /api/v1/members/:userId/owned-projects", () => {
  it("lists only open owned projects, sorted by name then id, with team ids", async () => {
    await insertMemberAdminProjects(
      [
        { id: "p-b", name: "Borealis", ownerUserId: MA_USERS.cto, teamIds: [MA_TEAMS.y, MA_TEAMS.x], lifecycle: "on_hold", needsOwner: true },
        { id: "p-a2", name: "Atlas", ownerUserId: MA_USERS.cto, teamIds: [MA_TEAMS.x], lifecycle: "active" },
        { id: "p-a1", name: "atlas", ownerUserId: MA_USERS.cto, teamIds: [MA_TEAMS.x] },
        { id: "p-done", name: "Done", ownerUserId: MA_USERS.cto, teamIds: [MA_TEAMS.x], lifecycle: "completed" },
        { id: "p-gone", name: "Gone", ownerUserId: MA_USERS.cto, teamIds: [MA_TEAMS.x], lifecycle: "canceled" },
        { id: "p-other", name: "Other", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x] },
      ],
      fixture.ownerUserId,
    );

    const response = await ownedProjects(MA_USERS.cto);

    expect(response.status).toBe(200);
    const body = memberOwnedProjectsResponseSchema.parse(await response.json());
    expect(body.truncated).toBe(false);
    expect(body.items.map((item) => item.id)).toEqual(["p-a1", "p-a2", "p-b"]);
    expect(body.items[2]).toEqual({
      id: "p-b",
      name: "Borealis",
      lifecycle: "on_hold",
      needsOwner: true,
      version: 1,
      teamIds: [MA_TEAMS.x, MA_TEAMS.y],
    });
  });

  it("caps the list and flags truncation", async () => {
    await insertMemberAdminProjects(
      Array.from({ length: MEMBER_OWNED_PROJECTS_MAX + 1 }, (_, index) => ({
        id: `p-${String(index).padStart(2, "0")}`,
        name: `Project ${String(index).padStart(2, "0")}`,
        ownerUserId: MA_USERS.director,
        teamIds: [MA_TEAMS.x],
      })),
      fixture.ownerUserId,
    );

    const body = memberOwnedProjectsResponseSchema.parse(await (await ownedProjects(MA_USERS.director)).json());

    expect(body.items).toHaveLength(MEMBER_OWNED_PROJECTS_MAX);
    expect(body.truncated).toBe(true);
  });

  it("answers 404 for the owner membership and an unknown user, 403 for every non-owner", async () => {
    await expectApiError(await ownedProjects(fixture.ownerUserId), 404, "NOT_FOUND");
    await expectApiError(await ownedProjects("ma-user-absent"), 404, "NOT_FOUND");
    for (const userId of [MA_USERS.director, MA_USERS.cto, MA_USERS.staff]) {
      const cookie = await signInMember(userId);
      await expectApiError(await ownedProjects(MA_USERS.staff, cookie), 403, "FORBIDDEN");
      await expectApiError(await ownedProjects("ma-user-absent", cookie), 403, "FORBIDDEN");
    }
  });
});

describe("PUT /api/v1/projects/:projectId/owner", () => {
  beforeEach(async () => {
    await insertMemberAdminProjects(
      [
        { id: "p-flagged", name: "Flagged", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "on_hold", needsOwner: true },
        { id: "p-done", name: "Done", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "completed" },
        // Team Y participates in a project, just not in `p-flagged`.
        { id: "p-y", name: "Yonder", ownerUserId: MA_USERS.leaderY, teamIds: [MA_TEAMS.y] },
      ],
      fixture.ownerUserId,
    );
  });

  it("hands a flagged project to an eligible CTO, clears needs_owner and keeps the lifecycle", async () => {
    const response = await reassign("p-flagged", { ownerUserId: MA_USERS.cto, expectedVersion: 1 });

    expect(response.status).toBe(200);
    const body = reassignProjectOwnerResponseSchema.parse(await response.json());
    expect(body).toMatchObject({ version: 2, project: { id: "p-flagged", lifecycle: "on_hold", needsOwner: false } });
    expect((await readMemberAdminProjects())[1]).toEqual({
      id: "p-flagged",
      owner_user_id: MA_USERS.cto,
      needs_owner: 0,
      lifecycle: "on_hold",
      version: 2,
    });
    const audit = await env.DB.prepare("SELECT action FROM audit_event WHERE resource_id = 'p-flagged'").all();
    expect(audit.results).toEqual([{ action: PROJECT_OWNER_REASSIGNED_OPERATION }]);

    // A retry with the same key replays.
    const replay = await reassign("p-flagged", { ownerUserId: MA_USERS.cto, expectedVersion: 1 });
    expect(replay.status).toBe(200);
    expect(reassignProjectOwnerResponseSchema.parse(await replay.json()).mutationId).toBe(body.mutationId);
  });

  it.each([
    ["a Staff member", MA_USERS.staff, "The accountable owner must be the owner, a Director or a CTO."],
    ["a Director outside the participating teams", MA_USERS.leaderY, "The accountable owner must belong to a team participating in the project."],
    ["an unknown user", "ma-user-absent", "The accountable owner must be an active member."],
  ])("refuses %s as the new owner", async (_label, ownerUserId, message) => {
    const before = await snapshotMemberAdminTables();
    await expectApiError(await reassign("p-flagged", { ownerUserId, expectedVersion: 1 }), 422, "VALIDATION_FAILED", {
      fieldErrors: { ownerUserId: [message] },
    });
    expect(await snapshotMemberAdminTables()).toEqual(before);
  });

  it("refuses a replay with 403 once the caller is no longer the owner, and replays it for the owner", async () => {
    const request = { ownerUserId: MA_USERS.cto, expectedVersion: 1 };
    const first = await reassign("p-flagged", request);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { project: { health: Record<string, unknown> } };
    const after = await snapshotMemberAdminTables();
    await env.DB.prepare("UPDATE member SET role = 'director' WHERE user_id = ?").bind(fixture.ownerUserId).run();
    const demoted = await snapshotMemberAdminTables();

    // Authority is re-read before the stored receipt, so the replay is refused.
    await expectApiError(await reassign("p-flagged", request), 403, "FORBIDDEN");
    expect(await snapshotMemberAdminTables()).toEqual(demoted);

    // Control: restored to `owner`, the same key replays the stored response.
    await env.DB.prepare("UPDATE member SET role = 'owner' WHERE user_id = ?").bind(fixture.ownerUserId).run();
    const replay = await reassign("p-flagged", request);
    expect(replay.status).toBe(200);
    // Live health is computed per request (TASK-081), so only its `computedAt` may differ.
    expect(await replay.json()).toEqual({
      ...firstBody,
      project: { ...firstBody.project, health: { ...firstBody.project.health, computedAt: expect.any(String) } },
    });
    expect(await snapshotMemberAdminTables()).toEqual(after);
  });

  it("refuses a closed project and a stale version", async () => {
    await expectApiError(
      await reassign("p-done", { ownerUserId: MA_USERS.cto, expectedVersion: 1 }),
      422,
      "TRANSITION_REJECTED",
      { reason: MEMBER_ADMIN_REASONS.projectClosed },
    );
    await expectApiError(
      await reassign("p-flagged", { ownerUserId: MA_USERS.cto, expectedVersion: 5 }, "reassign-2"),
      409,
      "VERSION_CONFLICT",
    );
  });

  it("answers 404 for an unknown project and 403 for a Director", async () => {
    await expectApiError(await reassign("p-absent", { ownerUserId: MA_USERS.cto, expectedVersion: 1 }), 404, "NOT_FOUND");
    const directorCookie = await signInMember(MA_USERS.director);
    await expectApiError(
      await reassign("p-flagged", { ownerUserId: MA_USERS.cto, expectedVersion: 1 }, "reassign-d", directorCookie),
      403,
      "FORBIDDEN",
    );
  });

  it("refuses the reassignment when the new owner leaves the participating team after the pre-check", async () => {
    const d1 = racingD1(() =>
      env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(MA_TEAMS.x, MA_USERS.cto).run(),
    );
    const before = await readMemberAdminProjects();

    const outcome = await reassignProjectOwner(d1, {
      actorId: fixture.ownerUserId,
      transport: "web",
      idempotencyKey: "race-1",
      bodyText: JSON.stringify({ ownerUserId: MA_USERS.cto, expectedVersion: 1 }),
      projectId: "p-flagged",
    });

    expect(outcome).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { ownerUserId: ["The accountable owner must belong to a team participating in the project."] },
    });
    expect(await readMemberAdminProjects()).toEqual(before);
  });
});

describe("member commands racing their own reads", () => {
  beforeEach(async () => {
    await insertMemberAdminProjects(
      [{ id: "p-atlas", name: "Atlas", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "active" }],
      fixture.ownerUserId,
    );
  });

  const removeBody = JSON.stringify({
    reason: "Left",
    expectedVersion: 1,
    transfers: [{ projectId: "p-atlas", ownerUserId: MA_USERS.cto, expectedVersion: 1 }],
  });

  function removeDirector(d1: D1Database) {
    return removeMember(d1, {
      actorId: fixture.ownerUserId,
      transport: "web",
      idempotencyKey: "race-remove",
      bodyText: removeBody,
      userId: MA_USERS.director,
    });
  }

  it("rolls a removal back when a project is created for the member before the batch", async () => {
    const d1 = racingD1(() =>
      insertMemberAdminProjects(
        [{ id: "p-late", name: "Late", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x] }],
        fixture.ownerUserId,
      ),
    );

    const outcome = await removeDirector(d1);

    expect(outcome).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { transfers: [transferRequiredMessage(["Late"])] },
      reason: MEMBER_ADMIN_REASONS.transferRequired,
    });
    expect(await env.DB.prepare("SELECT status FROM member WHERE user_id = ?").bind(MA_USERS.director).first()).toEqual({
      status: "active",
    });
    expect((await readMemberAdminProjects()).map((row) => [row.id, row.owner_user_id, row.version])).toEqual([
      ["p-atlas", MA_USERS.director, 1],
      ["p-late", MA_USERS.director, 1],
    ]);
  });

  it("rolls a removal back when another project is reassigned to the member before the batch", async () => {
    await insertMemberAdminProjects(
      [{ id: "p-cto", name: "Cirrus", ownerUserId: MA_USERS.cto, teamIds: [MA_TEAMS.x] }],
      fixture.ownerUserId,
    );
    const d1 = racingD1(() =>
      env.DB.prepare("UPDATE project SET owner_user_id = ? WHERE id = 'p-cto'").bind(MA_USERS.director).run(),
    );

    const outcome = await removeDirector(d1);

    expect(outcome).toMatchObject({ ok: false, reason: MEMBER_ADMIN_REASONS.transferRequired });
    expect(await env.DB.prepare("SELECT status FROM member WHERE user_id = ?").bind(MA_USERS.director).first()).toEqual({
      status: "active",
    });
  });

  it("rolls a removal back when the new owner is removed from the participating team before the batch", async () => {
    const d1 = racingD1(() =>
      env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(MA_TEAMS.x, MA_USERS.cto).run(),
    );
    const before = await snapshotMemberAdminTables();

    const outcome = await removeDirector(d1);

    expect(outcome).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { transfers: ["Atlas: The accountable owner must belong to a team participating in the project."] },
    });
    const after = await snapshotMemberAdminTables();
    expect({ ...after, teamMembership: [] }).toEqual({ ...before, teamMembership: [] });
  });

  it("rolls a suspension back with a conflict when a project is created for the member before the batch", async () => {
    const d1 = racingD1(() =>
      insertMemberAdminProjects(
        [{ id: "p-late", name: "Late", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x] }],
        fixture.ownerUserId,
      ),
    );

    const outcome = await suspendMember(d1, {
      actorId: fixture.ownerUserId,
      transport: "web",
      idempotencyKey: "race-suspend",
      bodyText: JSON.stringify({ reason: "Paused", expectedVersion: 1 }),
      userId: MA_USERS.director,
    });

    expect(outcome).toEqual({
      ok: false,
      code: "VERSION_CONFLICT",
      reason: MEMBER_ADMIN_REASONS.ownedProjectsChanged,
    });
    expect((await readMemberAdminProjects()).every((row) => row.needs_owner === 0)).toBe(true);
  });
});

describe("concurrent team removal of a project's new owner", () => {
  it("lets exactly one of a reassignment and the new owner's team removal win", async () => {
    await insertMemberAdminProjects(
      [{ id: "p-atlas", name: "Atlas", ownerUserId: MA_USERS.director, teamIds: [MA_TEAMS.x], lifecycle: "active" }],
      fixture.ownerUserId,
    );

    const [reassigned, removed] = await Promise.all([
      reassign("p-atlas", { ownerUserId: MA_USERS.cto, expectedVersion: 1 }, "reassign-race"),
      memberAdminApi(fixture.ownerCookie, `/api/v1/teams/${MA_TEAMS.x}/members/${MA_USERS.cto}`, {
        method: "DELETE",
        body: { expectedVersion: 1 },
        idempotencyKey: "team-remove-race",
      }),
    ]);

    const projects = await readMemberAdminProjects();
    const ctoInTeam = await env.DB.prepare("SELECT COUNT(*) AS n FROM team_membership WHERE team_id = ? AND user_id = ?")
      .bind(MA_TEAMS.x, MA_USERS.cto)
      .first<{ n: number }>();
    // Never both: a CTO owner outside every participating team.
    expect(projects[0]?.owner_user_id === MA_USERS.cto && ctoInTeam?.n === 0).toBe(false);
    expect([reassigned.status, removed.status].filter((status) => status === 200).length).toBeGreaterThanOrEqual(1);
  });
});
