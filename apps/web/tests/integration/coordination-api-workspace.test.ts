import {
  WORKLOAD_BASIS,
  WORKLOAD_CAPACITY_LABEL,
  teamWorkspaceListResponseSchema,
  teamWorkspaceResponseSchema,
  type TeamWorkspace,
} from "@dotteam/shared/contracts/coordination";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_HANDOVERS,
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_UPDATES,
  COORD_USERS,
  coordinationApi,
  removeTeamMembership,
  resetCoordinationRows,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";

// TASK-084 Team Workspace (UI-07, AC-01, AC-15, `B03-L2-01`): `owner` lists
// and opens every team, others only their own (404 elsewhere); workload of a
// member shared by two teams counts only projects the reader sees, states
// "Capacity: Unknown" and a non-performance basis; projects, handovers and
// updates are scoped the same way.

let fixture: CoordinationApiFixture;

beforeAll(async () => {
  fixture = await setupCoordinationApiFixture();
});

beforeEach(async () => {
  await resetCoordinationRows();
});

async function listAs(member: CoordinationApiMember) {
  const response = await coordinationApi(member, "/api/v1/team-workspaces");
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  return teamWorkspaceListResponseSchema.parse(await response.json()).items;
}

async function workspaceAs(member: CoordinationApiMember, teamId: string): Promise<TeamWorkspace> {
  const response = await coordinationApi(member, `/api/v1/team-workspaces/${encodeURIComponent(teamId)}`);
  expect(response.status).toBe(200);
  return teamWorkspaceResponseSchema.parse(await response.json()).workspace;
}

function workloadOf(workspace: TeamWorkspace, userId: string) {
  const entry = workspace.workload.members.find((item) => item.user.id === userId);
  if (entry === undefined) {
    throw new Error(`no workload for ${userId}`);
  }
  return {
    openTaskCount: entry.openTaskCount,
    inProgressCount: entry.inProgressCount,
    inReviewCount: entry.inReviewCount,
    overdueCount: entry.overdueCount,
    projectCount: entry.projectCount,
  };
}

describe("team workspace list", () => {
  it("lists every team for the owner and only own teams for others", async () => {
    expect((await listAs(fixture.owner)).map((item) => item.id)).toEqual([
      COORD_TEAMS.delivery,
      COORD_TEAMS.design,
      COORD_TEAMS.ops,
    ]);
    expect((await listAs(fixture.deliveryDirector)).map((item) => item.id)).toEqual([COORD_TEAMS.delivery]);
    expect((await listAs(fixture.dualStaff)).map((item) => item.id)).toEqual([COORD_TEAMS.delivery, COORD_TEAMS.design]);
    expect(await listAs(fixture.opsStaff)).toEqual([
      { id: COORD_TEAMS.ops, name: "Team ops", isMember: true, memberCount: 1, openProjectCount: 1 },
    ]);
    const [delivery] = await listAs(fixture.deliveryStaff);
    // Archive is completed, so Delivery has two open projects.
    expect(delivery).toEqual({ id: COORD_TEAMS.delivery, name: "Team delivery", isMember: true, memberCount: 3, openProjectCount: 2 });
  });
});

describe("team workspace detail", () => {
  it("answers 404 for a team outside the reader's teams and for an absent team", async () => {
    await expectApiError(await coordinationApi(fixture.deliveryDirector, `/api/v1/team-workspaces/${COORD_TEAMS.design}`), 404, "NOT_FOUND");
    await expectApiError(await coordinationApi(fixture.opsStaff, `/api/v1/team-workspaces/${COORD_TEAMS.delivery}`), 404, "NOT_FOUND");
    await expectApiError(await coordinationApi(fixture.owner, "/api/v1/team-workspaces/coord-team-absent"), 404, "NOT_FOUND");
    await expectApiError(
      await coordinationApi(fixture.owner, `/api/v1/team-workspaces/${"t".repeat(129)}`),
      404,
      "NOT_FOUND",
    );
    const ownerView = await workspaceAs(fixture.owner, COORD_TEAMS.design);
    expect(ownerView.isMember).toBe(false);
  });

  it("answers 404 on the next request after the reader leaves the team", async () => {
    await workspaceAs(fixture.deliveryDirector, COORD_TEAMS.delivery);
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
    await expectApiError(
      await coordinationApi(fixture.deliveryDirector, `/api/v1/team-workspaces/${COORD_TEAMS.delivery}`),
      404,
      "NOT_FOUND",
    );
  });

  it("counts a shared member's workload only over projects the reader sees", async () => {
    const delivery = await workspaceAs(fixture.deliveryDirector, COORD_TEAMS.delivery);
    expect(delivery.workload).toMatchObject({ capacity: "unknown", capacityLabel: WORKLOAD_CAPACITY_LABEL, basis: WORKLOAD_BASIS });
    // Design Private (in progress, overdue) is invisible to Delivery.
    expect(workloadOf(delivery, COORD_USERS.dualStaff)).toEqual({
      openTaskCount: 2,
      inProgressCount: 1,
      inReviewCount: 0,
      overdueCount: 0,
      projectCount: 2,
    });
    expect(workloadOf(delivery, COORD_USERS.deliveryStaff)).toEqual({
      openTaskCount: 0,
      inProgressCount: 0,
      inReviewCount: 0,
      overdueCount: 0,
      projectCount: 0,
    });

    const design = await workspaceAs(fixture.designCto, COORD_TEAMS.design);
    expect(workloadOf(design, COORD_USERS.dualStaff)).toEqual({
      openTaskCount: 2,
      inProgressCount: 2,
      inReviewCount: 0,
      overdueCount: 1,
      projectCount: 2,
    });

    const ownerDelivery = await workspaceAs(fixture.owner, COORD_TEAMS.delivery);
    expect(workloadOf(ownerDelivery, COORD_USERS.dualStaff)).toMatchObject({ openTaskCount: 3, overdueCount: 1, projectCount: 3 });
    expect(ownerDelivery.workload.members.map((item) => item.user.id)).toEqual([
      COORD_USERS.deliveryDirector,
      COORD_USERS.deliveryStaff,
      COORD_USERS.dualStaff,
    ]);
  });

  it("lists members, open visible projects with health and progress, handovers and posted updates", async () => {
    const delivery = await workspaceAs(fixture.deliveryStaff, COORD_TEAMS.delivery);
    expect(delivery.team).toEqual({ id: COORD_TEAMS.delivery, name: "Team delivery" });
    expect(delivery.members.map((item) => [item.id, item.role])).toEqual([
      [COORD_USERS.deliveryDirector, "director"],
      [COORD_USERS.deliveryStaff, "staff"],
      [COORD_USERS.dualStaff, "staff"],
    ]);
    expect(delivery.projects.map((item) => item.id)).toEqual([COORD_PROJECTS.shared, COORD_PROJECTS.delivery]);
    expect(delivery.projects[0]).toMatchObject({ lifecycle: "active", health: { basis: "live" }, progress: { reportingMode: "finite" } });
    expect(delivery.projectsTruncated).toBe(false);
    // The canceled handover is finished; the offered one is listed.
    expect(delivery.handovers.map((item) => item.id)).toEqual([COORD_HANDOVERS.shared]);
    expect(delivery.handovers[0]).toMatchObject({
      status: "offered",
      sendingTeam: { id: COORD_TEAMS.delivery },
      receivingTeam: { id: COORD_TEAMS.design },
      custodyTeam: { id: COORD_TEAMS.delivery },
    });
    // The Delivery draft is private; Design's posted update is on a Design-only project.
    expect(delivery.updates.map((item) => item.id)).toEqual([COORD_UPDATES.sharedPosted]);
    expect(delivery.updates[0]?.summaryExcerpt).toBe("Orbit shared update: launch checklist ready");

    const design = await workspaceAs(fixture.dualStaff, COORD_TEAMS.design);
    expect(design.projects.map((item) => item.id).sort()).toEqual([COORD_PROJECTS.designPrivate, COORD_PROJECTS.shared].sort());
    expect(design.updates.map((item) => item.id).sort()).toEqual([COORD_UPDATES.designPosted, COORD_UPDATES.sharedPosted].sort());
    expect(design.handovers.map((item) => item.id)).toEqual([COORD_HANDOVERS.shared]);
  });
});
