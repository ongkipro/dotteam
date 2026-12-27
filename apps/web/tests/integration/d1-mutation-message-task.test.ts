import { TASK_AUDIENCE_IDS_MAX, type TaskAudienceSnapshot } from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { prepareGuardedCreate, runGuardedCreate, runGuardedMutation, type GuardedCreateCommand } from "../../src/lib/guarded-mutation";
import {
  ROOMS,
  ROOTS,
  failed,
  idOf,
  ready,
  run,
  seedConversationFixture,
  snapshotDatabase,
} from "../helpers/db-mutation-conversation-fixture";
import { EXEC_NOW, EXEC_PROJECTS, EXEC_TASKS, EXEC_TEAMS, EXEC_USERS, removeTeamMember, selectRows, setRowColumn } from "../helpers/db-mutation-execution-fixture";

// TASK-188: a task created from a message (`HM-L1-03`). The source is a room
// the creator is a member of, and nothing is written when the people or the
// project behind the confirmed audience revision changed before the commit.

const { owner, director, staff, reviewer, teammate, outsider } = EXEC_USERS;
const TEAM = [director, staff, reviewer, teammate];

const SNAPSHOT: TaskAudienceSnapshot = {
  projectId: EXEC_PROJECTS.p,
  ownerUserId: owner,
  lifecycle: "active",
  archivedAt: null,
  sourceRoomId: ROOMS.x,
  projectViewerIds: [owner, ...TEAM],
  sourceMemberIds: TEAM,
};

function taskCommand(actorId: string = staff, messageId: string = ROOTS.x, snapshot = SNAPSHOT): GuardedCreateCommand<"task"> {
  return {
    actorId,
    transport: "web",
    idempotencyKey: crypto.randomUUID(),
    operation: "task.synthetic_created",
    resourceTable: "task",
    values: { project_id: EXEC_PROJECTS.p, title: "From a message", title_normalized: "from a message" },
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "message_source_member", messageId },
      { kind: "task_audience_unchanged", messageId, snapshot },
    ],
    children: [{ kind: "insert", table: "message_task_source", values: { message_id: messageId } }],
  };
}

const swapInTeamX = async () => {
  await removeTeamMember(EXEC_TEAMS.x, teammate);
  await run("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", EXEC_TEAMS.x, outsider);
};

beforeEach(seedConversationFixture);

describe("a task created from a message", () => {
  it("stores the source with the task when nothing changed, in any order of ids", async () => {
    const reversed = { ...SNAPSHOT, projectViewerIds: [...SNAPSHOT.projectViewerIds].reverse(), sourceMemberIds: [...TEAM].reverse() };
    const id = idOf(await runGuardedCreate(env.DB, taskCommand(staff, ROOTS.x, reversed)));
    expect(await selectRows("SELECT task_id, message_id FROM message_task_source")).toEqual([{ task_id: id, message_id: ROOTS.x }]);
  });

  it("refuses a source in a room the actor only oversees, does not see or that does not exist", async () => {
    const before = await snapshotDatabase();
    for (const [actorId, messageId] of [[owner, ROOTS.x], [staff, ROOTS.y], [staff, "message-absent"]] as const) {
      expect(await runGuardedCreate(env.DB, taskCommand(actorId, messageId)), `${actorId} ${messageId}`).toEqual(failed("message_source_member"));
      // The child holds the same rule when a caller leaves the conditions out.
      expect(await runGuardedCreate(env.DB, { ...taskCommand(actorId, messageId), rootConditions: [] })).toMatchObject({ code: "VALIDATION_FAILED" });
    }
    expect(await snapshotDatabase()).toEqual(before);
  });

  const changes: [string, () => Promise<unknown>][] = [
    ["one member of the same count is swapped", swapInTeamX],
    ["a member leaves", () => removeTeamMember(EXEC_TEAMS.x, teammate)],
    ["a person joins", () => run("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", EXEC_TEAMS.x, outsider)],
    ["a member is suspended", () => setRowColumn("member", teammate, "status", "suspended")],
    ["another team joins the project", () => run("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)", EXEC_PROJECTS.p, EXEC_TEAMS.z)],
    ["the project changes hands", () => run("UPDATE project SET owner_user_id = ? WHERE id = ?", director, EXEC_PROJECTS.p)],
    ["the project is archived", () => run("UPDATE project SET archived_at = ?, archived_by_user_id = ? WHERE id = ?", EXEC_NOW, owner, EXEC_PROJECTS.p)],
    ["the lifecycle changes", () => setRowColumn("project", EXEC_PROJECTS.p, "lifecycle", "draft")],
  ];
  it.each(changes)("writes nothing when %s between the snapshot and the commit", async (_label, change) => {
    const commit = ready(await prepareGuardedCreate(env.DB, taskCommand()));
    await change();
    const before = await snapshotDatabase();
    expect(await commit()).toEqual(failed("task_audience_unchanged"));
    // The same command answers the same at its pre-check.
    expect(await runGuardedCreate(env.DB, taskCommand())).toEqual(failed("task_audience_unchanged"));
    expect(await snapshotDatabase()).toEqual(before);
  });

  const swapInTeamY = async () => {
    await removeTeamMember(EXEC_TEAMS.y, EXEC_USERS.cto);
    await run("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", EXEC_TEAMS.y, outsider);
  };
  it.each([["source members", swapInTeamY], ["project viewers", swapInTeamX]])("compares the %s on their own, when the other group stays the same", async (_label, swap) => {
    // The room is the channel of team Y, which `staff` joins; the viewers of P come from team X only.
    await run("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", EXEC_TEAMS.y, staff);
    const snapshot = { ...SNAPSHOT, sourceRoomId: ROOMS.y, sourceMemberIds: [staff, EXEC_USERS.cto] };
    const commit = ready(await prepareGuardedCreate(env.DB, taskCommand(staff, ROOTS.y, snapshot)));
    await swap();
    const before = await snapshotDatabase();
    expect(await commit()).toEqual(failed("task_audience_unchanged"));
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("takes a source from a project discussion, whose members include the owner", async () => {
    const snapshot = { ...SNAPSHOT, sourceRoomId: ROOMS.p, sourceMemberIds: SNAPSHOT.projectViewerIds };
    for (const actorId of [staff, owner]) {
      idOf(await runGuardedCreate(env.DB, taskCommand(actorId, ROOTS.p, snapshot)));
    }
    const missing = { ...snapshot, sourceMemberIds: TEAM };
    expect(await runGuardedCreate(env.DB, taskCommand(staff, ROOTS.p, missing))).toEqual(failed("task_audience_unchanged"));
    for (const [person, answer] of [[teammate, "task_audience_unchanged"], [staff, "message_source_member"]] as const) {
      const viewers = SNAPSHOT.projectViewerIds.filter((id) => person === teammate || id !== teammate);
      const commit = ready(await prepareGuardedCreate(env.DB, taskCommand(staff, ROOTS.p, { ...snapshot, projectViewerIds: viewers, sourceMemberIds: viewers })));
      await removeTeamMember(EXEC_TEAMS.x, person);
      const before = await snapshotDatabase();
      expect(await commit()).toEqual(failed(answer));
      expect(await snapshotDatabase()).toEqual(before);
    }
  });

  it("refuses a snapshot of another project, room, archive time or message", async () => {
    const before = await snapshotDatabase();
    const wrong: Partial<TaskAudienceSnapshot>[] = [{ projectId: EXEC_PROJECTS.q }, { sourceRoomId: ROOMS.p }, { archivedAt: EXEC_NOW }];
    for (const part of wrong) {
      expect(await runGuardedCreate(env.DB, taskCommand(staff, ROOTS.x, { ...SNAPSHOT, ...part })), JSON.stringify(part)).toEqual(failed("task_audience_unchanged"));
    }
    expect(await runGuardedCreate(env.DB, taskCommand(staff, ROOTS.p))).toEqual(failed("task_audience_unchanged"));
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("reports the hidden source before the changed audience", async () => {
    const commit = ready(await prepareGuardedCreate(env.DB, taskCommand()));
    await removeTeamMember(EXEC_TEAMS.x, staff);
    const before = await snapshotDatabase();
    expect(await commit()).toEqual(failed("message_source_member"));
    expect(await snapshotDatabase()).toEqual(before);
  });

  it(`accepts ${TASK_AUDIENCE_IDS_MAX} ids in both lists and refuses one more by validation`, async () => {
    const extra = Array.from({ length: TASK_AUDIENCE_IDS_MAX - TEAM.length }, (_, index) => `crowd-${index}`);
    const crowd = JSON.stringify(extra);
    await run("INSERT INTO user (id, name, email) SELECT value, value, value || '@dotteam.test' FROM json_each(?)", crowd);
    await run("INSERT INTO member (id, user_id, role, status) SELECT 'member-' || value, value, 'staff', 'active' FROM json_each(?)", crowd);
    await run("INSERT INTO team_membership (team_id, user_id) SELECT ?, value FROM json_each(?)", EXEC_TEAMS.x, crowd);
    await run("UPDATE member SET status = 'suspended' WHERE user_id = ?", owner);
    const full = { ...SNAPSHOT, projectViewerIds: [...TEAM, ...extra], sourceMemberIds: [...TEAM, ...extra] };
    idOf(await runGuardedCreate(env.DB, taskCommand(staff, ROOTS.x, full)));
    const before = await snapshotDatabase();
    for (const list of ["projectViewerIds", "sourceMemberIds"] as const) {
      const over = { ...full, [list]: [...full[list], "one-more"] };
      expect(await runGuardedCreate(env.DB, taskCommand(staff, ROOTS.x, over)), list).toMatchObject({
        code: "VALIDATION_FAILED",
        fieldErrors: [{ field: `rootConditions[2].snapshot.${list}` }],
      });
    }
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("adds a source only while the task is created, and only one", async () => {
    const before = await snapshotDatabase();
    const source = { kind: "insert", table: "message_task_source", values: { message_id: ROOTS.x } } as const;
    expect(
      await runGuardedMutation(env.DB, {
        actorId: staff,
        transport: "web",
        idempotencyKey: "late-source",
        operation: "task.synthetic_updated",
        resourceTable: "task",
        resourceId: EXEC_TASKS.t,
        expectedVersion: 1,
        changes: { title: "x", title_normalized: "x" },
        children: [source],
      }),
    ).toMatchObject({ code: "VALIDATION_FAILED", fieldErrors: [expect.objectContaining({ field: expect.stringContaining("children[0]") })] });
    const twice = { ...taskCommand(), children: [source, { ...source, values: { message_id: ROOTS.p } }] };
    expect(await runGuardedCreate(env.DB, twice)).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(await snapshotDatabase()).toEqual(before);
  });
});
