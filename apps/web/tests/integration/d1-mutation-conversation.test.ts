import { CONVERSATION_RATE_LIMITS } from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { renderConversationCondition, type ConversationRootCondition } from "../../src/db/guarded-conversation-conditions";
import type { GuardedConditionSubject } from "../../src/db/guarded-root-conditions";
import { prepareGuardedCreate, runGuardedCreate, runGuardedMutation } from "../../src/lib/guarded-mutation";
import { conditionHolds, countRows } from "../helpers/db-mutation-coordination-fixture";
import {
  ROOMS,
  ROOTS,
  channelCommand,
  discussionCommand,
  failed,
  fillRateWindow,
  idOf,
  ready,
  renameCommand,
  run,
  seedConversationFixture,
  sendCommand,
  snapshotDatabase,
  withinOneWindow,
} from "../helpers/db-mutation-conversation-fixture";
import { EXEC_NOW, EXEC_PROJECTS, EXEC_TASKS, EXEC_TEAMS, EXEC_USERS, selectRows, setRowColumn } from "../helpers/db-mutation-execution-fixture";

// TASK-188 `conversation` root (`HM-R1`, `HM-R2`): opening, renaming and
// archiving a room, and the refusal of a `dm` room by every condition.

const { owner, director, staff, cto, outsider } = EXEC_USERS;

beforeEach(seedConversationFixture);

describe("opening a team channel", () => {
  it("lets the owner and the team's Director or CTO open one, and counts it for the person", async () => {
    for (const [actorId, teamId] of [[owner, EXEC_TEAMS.z], [director, EXEC_TEAMS.x], [cto, EXEC_TEAMS.y]] as const) {
      const id = idOf(await runGuardedCreate(env.DB, channelCommand(actorId, teamId, "Launch")));
      expect(await selectRows("SELECT kind, team_id, name, project_id, created_by_user_id, version FROM conversation WHERE id = ?", id)).toEqual([
        { kind: "team", team_id: teamId, name: "Launch", project_id: null, created_by_user_id: actorId, version: 1 },
      ]);
      expect(await selectRows("SELECT bucket_kind, scope_id, request_count FROM conversation_rate_limit WHERE actor_id = ?", actorId)).toEqual([
        { bucket_kind: "team_room_create", scope_id: actorId, request_count: 1 },
      ]);
    }
  });

  it("answers another team and an unknown team alike, except to the owner", async () => {
    const before = await snapshotDatabase();
    const refusals = [
      [staff, EXEC_TEAMS.x, "conversation_team_administrable"],
      [director, EXEC_TEAMS.y, "conversation_team_administrable"],
      [director, "team-absent", "conversation_team_administrable"],
      [owner, "team-absent", "conversation_team_exists"],
    ] as const;
    for (const [actorId, teamId, condition] of refusals) {
      expect(await runGuardedCreate(env.DB, channelCommand(actorId, teamId, "Launch")), `${actorId} ${teamId}`).toEqual(failed(condition));
    }
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("refuses the 11th channel of a person in an hour, over all teams, also in parallel", async () => {
    const { max } = CONVERSATION_RATE_LIMITS.team_room_create;
    const outcome = await withinOneWindow("team_room_create", async () => {
      await seedConversationFixture();
      const commands = Array.from({ length: max + 1 }, (_, index) =>
        channelCommand(owner, index % 2 === 0 ? EXEC_TEAMS.x : EXEC_TEAMS.y, `Channel ${index}`),
      );
      const commits = (await Promise.all(commands.map((command) => prepareGuardedCreate(env.DB, command)))).map(ready);
      return Promise.all(commits.map((commit) => commit()));
    });
    expect(outcome.filter((result) => result.ok)).toHaveLength(max);
    expect(outcome.filter((result) => !result.ok)).toEqual([failed("conversation_rate_open")]);
    // The stored text is exactly the hour and the next one, in the format of DEC-029.
    expect(
      await selectRows(`SELECT request_count, window_start = strftime('%Y-%m-%dT%H:00:00Z', window_start) AS starts,
        expires_at = strftime('%Y-%m-%dT%H:%M:%SZ', window_start, '+1 hour') AS ends FROM conversation_rate_limit`),
    ).toEqual([{ request_count: max, starts: 1, ends: 1 }]);
    expect(await countRows("conversation")).toBe(Object.keys(ROOMS).length + max);
    for (const table of ["audit_event", "outbox_event", "mutation_receipt"]) {
      expect(await countRows(table), table).toBe(max);
    }
    idOf(await runGuardedCreate(env.DB, channelCommand(director, EXEC_TEAMS.x, "Another person")));
    // A discussion is not limited, and does not count even when a caller sends the statement.
    const counts = () => selectRows("SELECT actor_id, request_count FROM conversation_rate_limit ORDER BY actor_id");
    const before = await counts();
    idOf(await runGuardedCreate(env.DB, { ...discussionCommand(owner, EXEC_PROJECTS.q), children: [{ kind: "set", table: "conversation_rate_limit" }] }));
    expect(await counts()).toEqual(before);
  });

  it("names the field when the team already has the channel name", async () => {
    const before = await snapshotDatabase();
    const result = await runGuardedCreate(env.DB, channelCommand(director, EXEC_TEAMS.x, "General"));
    expect(result).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(JSON.stringify(result)).toContain("values.name_normalized");
    expect(await snapshotDatabase()).toEqual(before);
  });
});

describe("opening a project discussion", () => {
  it("leaves one row after two concurrent opens", async () => {
    const commits = (await Promise.all([cto, owner].map((actorId) => prepareGuardedCreate(env.DB, discussionCommand(actorId, EXEC_PROJECTS.q))))).map(ready);
    const results = await Promise.all(commits.map((commit) => commit()));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toMatchObject({ code: "VALIDATION_FAILED", fieldErrors: [{ field: "values.project_id" }] });
    expect(await countRows("conversation", "project_id = ?", EXEC_PROJECTS.q)).toBe(1);
    expect(await countRows("outbox_event")).toBe(1);
    expect(await countRows("conversation_rate_limit")).toBe(0);
  });

  it("refuses a hidden project, a person without authority and a closed or archived project", async () => {
    await run("DELETE FROM message WHERE conversation_id = ?", ROOMS.p);
    await run("DELETE FROM conversation WHERE id = ?", ROOMS.p);
    const refusals = [
      [director, EXEC_PROJECTS.q, "conversation_project_visible"],
      [outsider, EXEC_PROJECTS.p, "conversation_project_visible"],
      [owner, "project-absent", "conversation_project_visible"],
      [staff, EXEC_PROJECTS.p, "conversation_project_leader"],
      [director, EXEC_PROJECTS.completed, "conversation_project_open"],
    ] as const;
    const before = await snapshotDatabase();
    for (const [actorId, projectId, condition] of refusals) {
      expect(await runGuardedCreate(env.DB, discussionCommand(actorId, projectId)), `${actorId} ${projectId}`).toEqual(failed(condition));
    }
    expect(await snapshotDatabase()).toEqual(before);
    // Canceled, and archived while the lifecycle still says active.
    const setState = (lifecycle: string, archivedAt: string | null) =>
      run("UPDATE project SET lifecycle = ?, archived_at = ?, archived_by_user_id = ? WHERE id = ?", lifecycle, archivedAt, archivedAt && owner, EXEC_PROJECTS.p);
    for (const state of [["canceled", null], ["active", EXEC_NOW]] as [string, string | null][]) {
      await setState(...state);
      const closed = await snapshotDatabase();
      expect(await runGuardedCreate(env.DB, discussionCommand(director, EXEC_PROJECTS.p)), state.join()).toEqual(failed("conversation_project_open"));
      expect(await snapshotDatabase()).toEqual(closed);
    }
    await setState("active", null);
    idOf(await runGuardedCreate(env.DB, discussionCommand(director, EXEC_PROJECTS.p)));
  });
});

describe("renaming and archiving", () => {
  it("renames, archives and restores a channel by version, without deleting a message", async () => {
    const rename = renameCommand(director);
    expect(await runGuardedMutation(env.DB, rename)).toMatchObject({ ok: true, result: { version: 2 } });
    expect(await runGuardedMutation(env.DB, { ...rename, idempotencyKey: "stale" })).toMatchObject({ code: "VERSION_CONFLICT" });
    const archive = (at: string | null, version: number) =>
      runGuardedMutation(env.DB, {
        ...renameCommand(owner, { expectedVersion: version, rootConditions: [{ kind: "conversation_administrable" }] }),
        changes: { archived_at: at, archived_by_user_id: at === null ? null : owner },
      });
    expect(await archive(EXEC_NOW, 2)).toMatchObject({ ok: true });
    expect(await runGuardedCreate(env.DB, sendCommand(staff))).toEqual(failed("conversation_writable"));
    expect(await runGuardedMutation(env.DB, renameCommand(director, { expectedVersion: 3 }))).toEqual(failed("conversation_writable"));
    expect(await archive(null, 3)).toMatchObject({ ok: true });
    idOf(await runGuardedCreate(env.DB, sendCommand(staff)));
    expect(await countRows("message", "conversation_id = ?", ROOMS.x)).toBe(3);
  });

  it("refuses a member without the role, a leader of another team and a changed scope", async () => {
    const before = await snapshotDatabase();
    expect(await runGuardedMutation(env.DB, renameCommand(staff))).toEqual(failed("conversation_administrable"));
    expect(await runGuardedMutation(env.DB, renameCommand(cto))).toEqual(failed("conversation_readable"));
    for (const changes of [{ team_id: EXEC_TEAMS.y }, { kind: "project" }, { project_id: EXEC_PROJECTS.q }]) {
      expect(await runGuardedMutation(env.DB, { ...renameCommand(director), changes } as never)).toMatchObject({ code: "VALIDATION_FAILED" });
    }
    // The table refuses both for a discussion, whose name is the project's.
    const discussion = { ...renameCommand(owner), resourceId: ROOMS.p };
    for (const changes of [discussion.changes, { archived_at: EXEC_NOW, archived_by_user_id: owner }]) {
      expect(await runGuardedMutation(env.DB, { ...discussion, changes })).toMatchObject({ code: "VALIDATION_FAILED" });
    }
    expect(await snapshotDatabase()).toEqual(before);
  });
});

it("gives administration to the owner and to a Director or CTO who is a member, on its own", async () => {
  const holds = (actorId: string, rowId: string) =>
    conditionHolds(renderConversationCondition({ kind: "conversation_administrable" }, actorId, { table: "conversation", rowId }));
  const leaders: Record<string, string[]> = { [ROOMS.x]: [owner, director], [ROOMS.y]: [owner, cto], [ROOMS.p]: [owner, director], "room-absent": [] };
  for (const [roomId, expected] of Object.entries(leaders)) {
    for (const actorId of Object.values(EXEC_USERS)) {
      expect(await holds(actorId, roomId), `${actorId} ${roomId}`).toBe(expected.includes(actorId));
    }
  }
  await setRowColumn("member", director, "status", "suspended");
  expect(await holds(director, ROOMS.x)).toBe(false);
  const before = await snapshotDatabase();
  const alone = { rootConditions: [{ kind: "conversation_administrable" }] } as const;
  expect(await runGuardedMutation(env.DB, renameCommand(cto, alone))).toEqual(failed("conversation_administrable"));
  expect(await snapshotDatabase()).toEqual(before);
});

describe("a dm room", () => {
  const send = (roomId: string, rootId: string | null = null): GuardedConditionSubject => ({
    table: "message",
    createValues: { conversation_id: roomId, root_message_id: rootId },
  });
  const open = (kind: string): GuardedConditionSubject => ({
    table: "conversation",
    createValues: { kind, team_id: EXEC_TEAMS.x, project_id: EXEC_PROJECTS.p, name: "Launch", name_normalized: "launch" },
  });
  const update = (rowId: string): GuardedConditionSubject => ({ table: "conversation", rowId });
  const task: GuardedConditionSubject = { table: "task", createValues: { project_id: EXEC_PROJECTS.p } };
  const audience = (sourceRoomId: string) => ({
    projectId: EXEC_PROJECTS.p,
    ownerUserId: owner,
    lifecycle: "active" as const,
    archivedAt: null,
    sourceRoomId,
    projectViewerIds: Object.values(EXEC_USERS).filter((id) => !([cto, outsider, EXEC_USERS.suspended] as string[]).includes(id)),
    sourceMemberIds: sourceRoomId === ROOMS.dm ? [director, staff] : [director, staff, EXEC_USERS.reviewer, EXEC_USERS.teammate],
  });

  // Each condition holds for the channel or discussion beside it, so only the kind of the room decides.
  const cases: [ConversationRootCondition, GuardedConditionSubject, GuardedConditionSubject, ConversationRootCondition?][] = [
    ...(["conversation_readable", "conversation_member", "conversation_writable", "message_reply_root", "conversation_rate_open"] as const).map(
      (kind) => [{ kind }, send(ROOMS.x), send(ROOMS.dm)] as [ConversationRootCondition, GuardedConditionSubject, GuardedConditionSubject],
    ),
    [{ kind: "message_reply_root" }, send(ROOMS.x, ROOTS.x), send(ROOMS.dm, ROOTS.dm)],
    [{ kind: "mentioned_users_in_conversation", userIds: [staff] }, send(ROOMS.x), send(ROOMS.dm)],
    ...(["conversation_readable", "conversation_administrable", "conversation_writable"] as const).map(
      (kind) => [{ kind }, update(ROOMS.x), update(ROOMS.dm)] as [ConversationRootCondition, GuardedConditionSubject, GuardedConditionSubject],
    ),
    ...(["conversation_team_administrable", "conversation_team_exists", "conversation_rate_open"] as const).map(
      (kind) => [{ kind }, open("team"), open("dm")] as [ConversationRootCondition, GuardedConditionSubject, GuardedConditionSubject],
    ),
    ...(["conversation_project_visible", "conversation_project_leader", "conversation_project_open"] as const).map(
      (kind) => [{ kind }, open("project"), open("dm")] as [ConversationRootCondition, GuardedConditionSubject, GuardedConditionSubject],
    ),
    [{ kind: "message_source_member", messageId: ROOTS.x }, task, task, { kind: "message_source_member", messageId: ROOTS.dm }],
    // A dm room has no member, so an empty list of them must not match either.
    ...[audience(ROOMS.dm), { ...audience(ROOMS.dm), sourceMemberIds: [] }].map(
      (snapshot) =>
        [
          { kind: "task_audience_unchanged", messageId: ROOTS.x, snapshot: audience(ROOMS.x) },
          task,
          task,
          { kind: "task_audience_unchanged", messageId: ROOTS.dm, snapshot },
        ] as [ConversationRootCondition, GuardedConditionSubject, GuardedConditionSubject, ConversationRootCondition],
    ),
  ];

  it.each(cases)("is refused by $kind", async (condition, live, dm, dmCondition = condition) => {
    expect(await conditionHolds(renderConversationCondition(condition, director, live))).toBe(true);
    expect(await conditionHolds(renderConversationCondition(dmCondition, director, dm))).toBe(false);
  });

  it("is not open to the owner's oversight", async () => {
    const holds = (kind: "conversation_readable" | "conversation_administrable", subject: GuardedConditionSubject) =>
      conditionHolds(renderConversationCondition({ kind }, owner, subject));
    for (const [roomId, expected] of [[ROOMS.x, true], [ROOMS.dm, false]] as const) {
      expect(await holds("conversation_readable", send(roomId))).toBe(expected);
      expect(await holds("conversation_readable", update(roomId))).toBe(expected);
      expect(await holds("conversation_administrable", update(roomId))).toBe(expected);
    }
  });

  it("cannot be opened, written to or used as a task source", async () => {
    const before = await snapshotDatabase();
    const base = channelCommand(owner, EXEC_TEAMS.x, "Direct");
    for (const kind of ["dm", "team"]) {
      const values = { kind, dm_first_user_id: director, dm_second_user_id: staff };
      expect(await runGuardedCreate(env.DB, { ...base, values } as never)).toMatchObject({ code: "VALIDATION_FAILED" });
    }
    expect(await runGuardedCreate(env.DB, sendCommand(director, { roomId: ROOMS.dm }))).toEqual(failed("conversation_readable"));
    // Also without conditions no child reaches a dm message.
    expect(
      await runGuardedCreate(env.DB, {
        actorId: director,
        transport: "web",
        idempotencyKey: "dm-task",
        operation: "task.synthetic_created",
        resourceTable: "task",
        values: { project_id: EXEC_PROJECTS.p, title: "T", title_normalized: "t" },
        children: [{ kind: "insert", table: "message_task_source", values: { message_id: ROOTS.dm } }],
      }),
    ).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(await countRows("task", "id NOT IN (?, ?)", EXEC_TASKS.t, EXEC_TASKS.q)).toBe(0);
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("keeps the rate of a full window closed only for its own scope", async () => {
    await fillRateWindow("team_room_create", director, director);
    const rate = (subject: GuardedConditionSubject) => conditionHolds(renderConversationCondition({ kind: "conversation_rate_open" }, director, subject));
    expect([await rate(open("team")), await rate(send(ROOMS.x))]).toEqual([false, true]);
  });
});
