import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { GuardedRootCondition } from "../../src/db/guarded-root-conditions";
import { prepareGuardedCreate, prepareGuardedMutation, runGuardedCreate, runGuardedMutation, type GuardedCreateCommand, type PreparedGuardedMutation } from "../../src/lib/guarded-mutation";
import {
  ROOMS,
  channelCommand,
  discussionCommand,
  failed,
  fillRateWindow,
  idOf,
  insertMessage,
  ready,
  renameCommand,
  run,
  seedConversationFixture,
  sendCommand,
  snapshotDatabase,
} from "../helpers/db-mutation-conversation-fixture";
import { EXEC_NOW, EXEC_PROJECTS, EXEC_TEAMS, EXEC_USERS, removeTeamMember, setRowColumn } from "../helpers/db-mutation-execution-fixture";

// TASK-188 order of answers (`HM-R2`): when several conditions fail, the
// earliest step is reported, in the pre-check and in the explanation of a
// batch that lost the race alike, and nothing is written.

const { owner, director, staff, reviewer } = EXEC_USERS;
const FRESH_ROOT = "root-fresh";

const setRole = (userId: string, role: string) => run("UPDATE member SET role = ? WHERE user_id = ?", role, userId);
const archiveRoom = () => run("UPDATE conversation SET archived_at = ?, archived_by_user_id = ? WHERE id = ?", EXEC_NOW, director, ROOMS.x);

interface Step {
  answer: object;
  stale?: true;
  /** Makes the step fail after the command was prepared. */
  fail: () => Promise<unknown>;
}
const step = (condition: string, fail: Step["fail"]): Step => ({ answer: failed(condition), fail });

/** The caller's list back to front: the answer never follows it, before or after a lost batch. */
const reversed = <T extends { rootConditions?: readonly GuardedRootCondition[] }>(command: T): T => ({
  ...command,
  rootConditions: [...(command.rootConditions ?? [])].reverse(),
});

const FLOWS: Record<string, { prepare: () => Promise<PreparedGuardedMutation>; steps: Step[] }> = {
  "a message": {
    prepare: () => prepareGuardedCreate(env.DB, reversed(sendCommand(staff, { rootId: FRESH_ROOT, mentions: [reviewer] }))),
    steps: [
      { answer: { ok: false, code: "FORBIDDEN" }, fail: () => setRowColumn("member", staff, "status", "suspended") },
      step("conversation_readable", async () => {
        await setRole(staff, "staff");
        await removeTeamMember(EXEC_TEAMS.x, staff);
      }),
      // An `owner` outside the team reads the room but is not a member.
      step("conversation_member", async () => {
        await setRole(staff, "owner");
        await removeTeamMember(EXEC_TEAMS.x, staff);
      }),
      step("conversation_writable", archiveRoom),
      step("message_reply_root", () => run("DELETE FROM message WHERE id = ?", FRESH_ROOT)),
      step("mentioned_users_in_conversation", () => removeTeamMember(EXEC_TEAMS.x, reviewer)),
      step("conversation_rate_open", () => fillRateWindow("message_send", staff, ROOMS.x)),
    ],
  },
  "a rename": {
    prepare: () => prepareGuardedMutation(env.DB, reversed(renameCommand(director))),
    steps: [
      step("conversation_readable", () => removeTeamMember(EXEC_TEAMS.x, director)),
      step("conversation_administrable", () => setRole(director, "staff")),
      {
        answer: expect.objectContaining({ ok: false, code: "VERSION_CONFLICT" }) as object,
        stale: true,
        fail: () => run("UPDATE conversation SET version = version + 1 WHERE id = ?", ROOMS.x),
      },
      step("conversation_writable", archiveRoom),
    ],
  },
  "a discussion": {
    prepare: () => prepareGuardedCreate(env.DB, reversed(discussionCommand(director, EXEC_PROJECTS.p))),
    steps: [
      step("conversation_project_visible", () => removeTeamMember(EXEC_TEAMS.x, director)),
      step("conversation_project_leader", () => setRole(director, "staff")),
      step("conversation_project_open", () => setRowColumn("project", EXEC_PROJECTS.p, "lifecycle", "completed")),
    ],
  },
  "a channel": {
    prepare: () => prepareGuardedCreate(env.DB, reversed(channelCommand(director, EXEC_TEAMS.x, "Launch"))),
    steps: [
      step("conversation_team_administrable", () => setRole(director, "staff")),
      step("conversation_rate_open", () => fillRateWindow("team_room_create", director, director)),
    ],
  },
};

beforeEach(async () => {
  await seedConversationFixture();
  await insertMessage(FRESH_ROOT, ROOMS.x, 3);
  await run("DELETE FROM message WHERE conversation_id = ?", ROOMS.p);
  await run("DELETE FROM conversation WHERE id = ?", ROOMS.p);
});

const cases = Object.entries(FLOWS).flatMap(([flow, { prepare, steps }]) =>
  steps.flatMap((earlier, index) =>
    steps.slice(index).map((later, offset) => ({ name: `${flow}: step ${index + 1} with ${index + 1 + offset}`, prepare, earlier, later })),
  ),
);

describe("order of answers", () => {
  it.each(cases)("$name", async ({ prepare, earlier, later }) => {
    const commit = ready(await prepare());
    if (later !== earlier) {
      await later.fail();
    }
    await earlier.fail();
    const before = await snapshotDatabase();
    expect(await commit()).toEqual(earlier.answer);
    const again = await prepare();
    // A stale version is explained by the commit, every other answer by the pre-check.
    expect(again.status === "ready" ? await again.commit() : again.result).toEqual(earlier.answer);
    expect(again.status).toBe(earlier.stale ? "ready" : "resolved");
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("names an unknown team before the full window, but after the authority", async () => {
    await fillRateWindow("team_room_create", owner, owner);
    await fillRateWindow("team_room_create", director, director);
    const before = await snapshotDatabase();
    for (const [actorId, condition] of [[owner, "conversation_team_exists"], [director, "conversation_team_administrable"]] as const) {
      const command = channelCommand(actorId, "team-absent", "Launch");
      expect(await runGuardedCreate(env.DB, command)).toEqual(failed(condition));
      expect(await runGuardedCreate(env.DB, reversed(command))).toEqual(failed(condition));
    }
    expect(await snapshotDatabase()).toEqual(before);
  });
});

describe("a stored receipt", () => {
  it("is returned to a member after the room was archived, and to nobody who lost the room", async () => {
    const command = sendCommand(staff, { key: "kept", mentions: [reviewer] });
    const first = await runGuardedCreate(env.DB, command);
    idOf(first);
    await archiveRoom();
    await removeTeamMember(EXEC_TEAMS.x, reviewer);
    expect(await runGuardedCreate(env.DB, command)).toEqual({ ...first, replayed: true });
    await removeTeamMember(EXEC_TEAMS.x, staff);
    const before = await snapshotDatabase();
    expect(await runGuardedCreate(env.DB, command)).toEqual(failed("conversation_readable"));
    await setRole(staff, "owner");
    expect(await runGuardedCreate(env.DB, command)).toEqual(failed("conversation_member"));
    await setRole(staff, "staff");
    expect(await snapshotDatabase()).toEqual(before);
  });

  const rename = () => {
    const command = renameCommand(director);
    return (operation = command.operation) => runGuardedMutation(env.DB, { ...command, operation });
  };
  const create = (command: GuardedCreateCommand<"conversation">) => () => (operation = command.operation) => runGuardedCreate(env.DB, { ...command, operation });
  const discussion = create(discussionCommand(director, EXEC_PROJECTS.p));
  const channel = create(channelCommand(director, EXEC_TEAMS.x, "Launch"));
  const leave = () => removeTeamMember(EXEC_TEAMS.x, director);
  const demote = () => setRole(director, "staff");

  // Access is decided first; the state of the room, its version and the window only after the receipt.
  it.each([
    ["a rename", "the room is lost", rename, leave, "conversation_readable"],
    ["a rename", "the role is lost", rename, demote, "conversation_administrable"],
    ["a rename", "the room is archived at a newer version", rename, archiveRoom, null],
    ["a discussion", "the project is hidden", discussion, leave, "conversation_project_visible"],
    ["a discussion", "the role is lost", discussion, demote, "conversation_project_leader"],
    ["a discussion", "the project is closed", discussion, () => setRowColumn("project", EXEC_PROJECTS.p, "lifecycle", "completed"), null],
    ["a channel", "the role is lost", channel, demote, "conversation_team_administrable"],
    [
      "a channel",
      "the window is full",
      channel,
      async () => {
        await run("DELETE FROM conversation_rate_limit");
        await fillRateWindow("team_room_create", director, director);
      },
      null,
    ],
  ] as const)("of %s after %s", async (_flow, _change, prepare, change, denied) => {
    const call = prepare();
    const first = await call();
    idOf(first);
    await change();
    const before = await snapshotDatabase();
    expect(await call()).toEqual(denied === null ? { ...first, replayed: true } : failed(denied));
    // The same key with another payload.
    expect(await call("conversation.synthetic_other")).toMatchObject(denied === null ? { code: "IDEMPOTENCY_CONFLICT" } : failed(denied));
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("is withheld when the room is lost between two parallel sends with one key", async () => {
    const command = sendCommand(staff, { key: "raced" });
    const [first, second] = (await Promise.all([1, 2].map(() => prepareGuardedCreate(env.DB, command)))).map(ready);
    idOf(await first!());
    await removeTeamMember(EXEC_TEAMS.x, staff);
    const before = await snapshotDatabase();
    expect(await second!()).toEqual(failed("conversation_readable"));
    expect(await snapshotDatabase()).toEqual(before);
  });
});
