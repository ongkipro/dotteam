import { TEAM_REMOVAL_OWNER_REASON } from "@dotteam/shared/contracts/teams";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareGuardedMutation } from "../../src/lib/guarded-mutation";
import { TEAM_OPERATIONS, removalRefusalMessage } from "../../src/lib/teams/team-commands";
import { expectApiError } from "../helpers/api-envelope";
import {
  SEEDED_TEAM_LEDGER,
  TEAM_IDS,
  TEAM_USERS,
  countTeamLedger,
  insertTeamProjects,
  readTeamRow,
  readTeamUserIds,
  resetTeamRows,
  setupTeamApiFixture,
  teamApi,
  type TeamApiFixture,
} from "../helpers/team-fixture";

// TASK-040 `L2-03`: removing a member from a team is refused (422, naming the
// projects) when a non-closed project's non-`owner` accountable owner would
// be left outside every participating team. The check is a guard root
// condition ANDed into the team UPDATE, so a project created between the
// pre-check and the batch is still caught inside the writing transaction.

let fixture: TeamApiFixture;

beforeAll(async () => {
  fixture = await setupTeamApiFixture();
});

beforeEach(async () => {
  await resetTeamRows();
});

function removeFromTeam(teamId: string, userId: string, expectedVersion = 1, key = "remove-1") {
  return teamApi(fixture.owner, `/api/v1/teams/${teamId}/members/${userId}`, {
    method: "DELETE",
    body: { expectedVersion },
    idempotencyKey: key,
  });
}

async function addToTeam(teamId: string, userId: string, expectedVersion = 1) {
  const response = await teamApi(fixture.owner, `/api/v1/teams/${teamId}/members`, {
    method: "POST",
    body: { userId, expectedVersion },
    idempotencyKey: `add-${teamId}-${userId}`,
  });
  expect(response.status).toBe(200);
}

async function expectRefused(response: Response, projectNames: string[]) {
  await expectApiError(response, 422, "VALIDATION_FAILED", {
    fieldErrors: { userId: [removalRefusalMessage(projectNames)] },
    reason: TEAM_REMOVAL_OWNER_REASON,
  });
}

describe("team member removal and accountable owners", () => {
  it("refuses to remove a Director from the only participating team of a project they own", async () => {
    await insertTeamProjects(
      [{ id: "project-atlas", name: "Atlas", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.x] }],
      fixture.owner.userId,
    );

    await expectRefused(await removeFromTeam(TEAM_IDS.x, TEAM_USERS.director), ["Atlas"]);
    expect(await readTeamUserIds(TEAM_IDS.x)).toContain(TEAM_USERS.director);
    expect(await readTeamRow(TEAM_IDS.x)).toEqual({ name: "Delivery", version: 1 });
    expect(await countTeamLedger()).toEqual(SEEDED_TEAM_LEDGER);
  });

  it("names every affected project in name order and ignores unaffected ones", async () => {
    await insertTeamProjects(
      [
        { id: "project-b", name: "Borealis", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.x, TEAM_IDS.z] },
        { id: "project-a", name: "Atlas", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.x], lifecycle: "active" },
        { id: "project-c", name: "Cirrus", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.x], lifecycle: "on_hold" },
        { id: "project-d", name: "Done", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.x], lifecycle: "completed" },
        { id: "project-e", name: "Ended", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.x], lifecycle: "canceled" },
        { id: "project-f", name: "Foreign", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.y] },
        { id: "project-g", name: "Guided", ownerUserId: TEAM_USERS.cto, teamIds: [TEAM_IDS.x] },
      ],
      fixture.owner.userId,
    );

    await expectRefused(await removeFromTeam(TEAM_IDS.x, TEAM_USERS.director), ["Atlas", "Borealis", "Cirrus"]);
  });

  it("lists at most ten projects, then the remaining count", () => {
    const names = Array.from({ length: 12 }, (_, index) => `P${String(index).padStart(2, "0")}`);

    expect(removalRefusalMessage(names)).toContain("P09 and 2 more.");
    expect(removalRefusalMessage(names)).not.toContain("P10");
  });

  it("allows the removal when the owner stays in another participating team", async () => {
    await insertTeamProjects(
      [{ id: "project-atlas", name: "Atlas", ownerUserId: TEAM_USERS.cto, teamIds: [TEAM_IDS.x, TEAM_IDS.y] }],
      fixture.owner.userId,
    );

    expect((await removeFromTeam(TEAM_IDS.x, TEAM_USERS.cto)).status).toBe(200);
    expect(await readTeamUserIds(TEAM_IDS.x)).not.toContain(TEAM_USERS.cto);
  });

  it("refuses the second removal once the owner's last participating team would go", async () => {
    await insertTeamProjects(
      [{ id: "project-atlas", name: "Atlas", ownerUserId: TEAM_USERS.cto, teamIds: [TEAM_IDS.x, TEAM_IDS.y] }],
      fixture.owner.userId,
    );
    expect((await removeFromTeam(TEAM_IDS.x, TEAM_USERS.cto)).status).toBe(200);

    await expectRefused(await removeFromTeam(TEAM_IDS.y, TEAM_USERS.cto, 1, "remove-2"), ["Atlas"]);
  });

  it("allows the removal when every owned project on the team is closed", async () => {
    await insertTeamProjects(
      [
        { id: "project-d", name: "Done", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.x], lifecycle: "completed" },
        { id: "project-e", name: "Ended", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.x], lifecycle: "canceled" },
      ],
      fixture.owner.userId,
    );

    expect((await removeFromTeam(TEAM_IDS.x, TEAM_USERS.director)).status).toBe(200);
  });

  it("never protects a project owned by the workspace owner", async () => {
    await addToTeam(TEAM_IDS.z, fixture.owner.userId);
    await insertTeamProjects(
      [{ id: "project-owned", name: "Owned", ownerUserId: fixture.owner.userId, teamIds: [TEAM_IDS.z] }],
      fixture.owner.userId,
    );

    expect((await removeFromTeam(TEAM_IDS.z, fixture.owner.userId, 2)).status).toBe(200);
  });

  it("allows removing a member who owns nothing on that team", async () => {
    await insertTeamProjects(
      [{ id: "project-atlas", name: "Atlas", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.x] }],
      fixture.owner.userId,
    );

    expect((await removeFromTeam(TEAM_IDS.x, TEAM_USERS.staff)).status).toBe(200);
  });

  it("refuses a removal when the project was created after the pre-check", async () => {
    const prepared = await prepareGuardedMutation(env.DB, {
      actorId: fixture.owner.userId,
      transport: "web",
      idempotencyKey: "race-remove",
      operation: TEAM_OPERATIONS.memberRemoved,
      resourceTable: "team",
      resourceId: TEAM_IDS.x,
      expectedVersion: 1,
      changes: {},
      children: [{ kind: "delete", table: "team_membership", where: { user_id: TEAM_USERS.director } }],
      rootConditions: [
        { kind: "team_has_member", userId: TEAM_USERS.director },
        { kind: "keeps_project_owners_in_teams", userId: TEAM_USERS.director },
      ],
    });
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") {
      return;
    }

    // A project create committed between the pre-check and the batch.
    await insertTeamProjects(
      [{ id: "project-late", name: "Late", ownerUserId: TEAM_USERS.director, teamIds: [TEAM_IDS.x] }],
      fixture.owner.userId,
    );

    expect(await prepared.commit()).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "keeps_project_owners_in_teams",
    });
    expect(await readTeamUserIds(TEAM_IDS.x)).toContain(TEAM_USERS.director);
    expect(await readTeamRow(TEAM_IDS.x)).toEqual({ name: "Delivery", version: 1 });
    expect((await countTeamLedger()).mutationReceipts).toBe(0);
  });

  it("refuses a project create naming an owner whose team access a removal just ended", async () => {
    expect((await removeFromTeam(TEAM_IDS.x, TEAM_USERS.director)).status).toBe(200);

    const response = await teamApi(fixture.owner, "/api/v1/projects", {
      method: "POST",
      body: { name: "Late", teamIds: [TEAM_IDS.x], ownerUserId: TEAM_USERS.director },
      idempotencyKey: "project-after-removal",
    });

    expect(response.status).toBe(422);
    expect(((await response.json()) as { fieldErrors: Record<string, string[]> }).fieldErrors).toHaveProperty(
      "ownerUserId",
    );
  });
});
