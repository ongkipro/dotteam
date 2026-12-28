import type { ConversationDetail, Message } from "@dotteam/shared/contracts/conversations";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  conversationQueryKeys,
  denyRoom,
  openRoomAnew,
  openThreadAnew,
  withNewerChoice,
  type OpenThreadReading,
  type RoomReading,
  type ThreadReading,
} from "../../src/app/api/conversations";
import { inboxTabOf, validateInboxSearch } from "../../src/app/features/inbox/inbox-definitions";
import { hasReadToEnd, readStart, seenAfter, unreadStart } from "../../src/app/features/messages/message-history";
import {
  decisionSearchOf,
  messagesOriginOf,
  returnTargetOf,
  roomListSearchOf,
  roomSearchOf,
} from "../../src/app/features/messages/messages-search";

// TASK-190: what the address of a room may say, where its way back leads, and
// that the text of a thread goes with the access to its room.

const projectRoom = { id: "r1", kind: "project", access: "member", project: { id: "p1", name: "Site" } } as ConversationDetail;
const teamRoom = { id: "r2", kind: "team", access: "member", team: { id: "t1", name: "Design" } } as ConversationDetail;

describe("the way back of a room", () => {
  it("is one of the known screens, never an address", () => {
    for (const value of ["https://evil.example", "//evil.example", "/app/projects", "javascript:alert(1)", "projects", "__proto__", "", 1, null, ["inbox"], { from: "inbox" }]) {
      expect(messagesOriginOf(value), String(value)).toBeUndefined();
      expect(roomSearchOf({ from: value })).toEqual({});
    }
    expect(messagesOriginOf("inbox-messages")).toBe("inbox-messages");
    expect(messagesOriginOf("project-tasks")).toBe("project-tasks");
  });

  it("takes the project from the room itself, so another kind of room has none", () => {
    expect(returnTargetOf("project-tasks", projectRoom)).toMatchObject({ kind: "project", projectId: "p1", tab: { label: "Tasks" } });
    expect(returnTargetOf("project-tasks", teamRoom)).toBeNull();
    expect(returnTargetOf("project-tasks", undefined)).toBeNull();
    expect(returnTargetOf(undefined, projectRoom)).toBeNull();
    expect(returnTargetOf("inbox-messages", undefined)).toEqual({ kind: "inbox", onlyMessages: true });
  });
});

describe("the search of the Messages URLs", () => {
  it("keeps ids that the server would look up and drops everything else", () => {
    expect(roomSearchOf({ thread: "a", at: "b", from: "inbox" })).toEqual({ thread: "a", at: "b", from: "inbox" });
    expect(roomSearchOf({ thread: "x".repeat(129), at: " " })).toEqual({});
    expect(roomSearchOf({ thread: ["a"], at: 5 })).toEqual({});
    expect(roomListSearchOf({ unread: true })).toEqual({ unread: true });
    expect(roomListSearchOf({ unread: "true" })).toEqual({});
  });

  it("opens a decision only for a named room and message", () => {
    expect(decisionSearchOf({ discussion: "r1" })).toEqual({});
    expect(decisionSearchOf({ discussion: "r1", message: "m1", from: "//evil.example" })).toEqual({ discussion: "r1", message: "m1" });
  });

  it("has the Messages filter of the Inbox on Updates only", () => {
    expect(validateInboxSearch({ tab: "updates", filter: "messages" })).toEqual({ tab: "updates", filter: "messages" });
    expect(validateInboxSearch({ tab: "updates", filter: "tasks" })).toEqual({ tab: "updates" });
    expect(validateInboxSearch({ filter: "messages" })).toEqual({});
    expect(validateInboxSearch({ tab: "action", filter: "messages" })).not.toHaveProperty("filter");
    expect(inboxTabOf({ filter: "messages" })).toBe("action");
  });
});

describe("held threads", () => {
  const root = { id: "m1", text: "Secret root" } as Message;
  const thread: ThreadReading = { state: "open", root, subscription: null, unreadReplies: null, items: [], olderCursor: null };
  const open = (access: "member" | "oversight"): RoomReading => ({
    state: "open",
    room: { ...teamRoom, access } as ConversationDetail,
    items: [],
    olderCursor: null,
  });
  const key = conversationQueryKeys.thread("r2", "m1");
  function clientWith(access: "member" | "oversight") {
    const client = new QueryClient();
    client.setQueryData(conversationQueryKeys.room("r2"), open(access));
    client.setQueryData(key, thread);
    return client;
  }

  it("go with a denied room: off the screen at once, on the screen as not available", () => {
    for (const reason of ["gone", "changed"] as const) {
      const left = clientWith("member");
      denyRoom(left, "r2", reason);
      expect(left.getQueryData(key), reason).toBeUndefined();

      const shown = clientWith("member");
      const stop = new QueryObserver(shown, { queryKey: key, enabled: false }).subscribe(() => {});
      denyRoom(shown, "r2", reason);
      expect(shown.getQueryData(key), reason).toEqual({ state: "denied" });
      stop();
    }
  });

  it("on the screen are as never read, not as denied, when their room is opened anew", () => {
    const client = clientWith("oversight");
    const stop = new QueryObserver(client, { queryKey: key, enabled: false }).subscribe(() => {});
    openRoomAnew(client, "r2", "oversight");
    expect(client.getQueryData(key)).toBeUndefined();
    stop();
  });

  it("go when a room under oversight is opened anew, and stay for a member", () => {
    const watched = clientWith("oversight");
    openRoomAnew(watched, "r2", "oversight");
    expect(watched.getQueryData(key)).toBeUndefined();
    const member = clientWith("member");
    openRoomAnew(member, "r2", "member");
    expect(member.getQueryData(key)).toBe(thread);
  });

  it("are read again on opening only where they do not refresh by themselves", () => {
    const watched = clientWith("oversight");
    openThreadAnew(watched, "r2", "m1");
    expect(watched.getQueryData(key)).toBeUndefined();
    const member = clientWith("member");
    openThreadAnew(member, "r2", "m1");
    expect(member.getQueryData(key)).toBe(thread);
  });
});

describe("a thread that was read while the choice of alerts changed", () => {
  const root = { id: "m1" } as Message;
  const at = (version: number, choice: "follow" | "mute"): OpenThreadReading => ({
    state: "open",
    root,
    subscription: { choice, version } as OpenThreadReading["subscription"],
    unreadReplies: 0,
    items: [],
    olderCursor: null,
  });
  it("keeps the choice with the higher version", () => {
    expect(withNewerChoice(at(1, "follow"), at(2, "mute")).subscription).toEqual({ choice: "mute", version: 2 });
    expect(withNewerChoice(at(3, "follow"), at(2, "mute")).subscription).toEqual({ choice: "follow", version: 3 });
    expect(withNewerChoice(at(1, "follow"), { state: "denied" }).subscription).toEqual({ choice: "follow", version: 1 });
    // Under oversight there is none, whatever was held before.
    expect(withNewerChoice({ ...at(1, "follow"), subscription: null }, at(2, "mute")).subscription).toBeNull();
  });
});

describe("how far a room or a thread was read", () => {
  const items = [1, 2, 3, 4, 5].map((sequence) => ({ id: `m${sequence}`, sequence, sender: { id: sequence === 4 ? "me" : "ana" } }) as Message);
  const complete = { items, olderCursor: null };
  const opened = { atEnd: false, from: Infinity };

  it("starts at the first unread message of other people", () => {
    expect(unreadStart(complete, "me", 2)).toBe(3);
    // More are counted than others wrote here: the rest is in other threads.
    expect(unreadStart(complete, "me", 9)).toBe(1);
    // Or further back than what is held.
    expect(unreadStart({ items, olderCursor: "m1" }, "me", 9)).toBe(-Infinity);
    expect(unreadStart({ items: [items[3]!], olderCursor: null }, "me", 1)).toBe(Infinity);
  });

  it("starts nowhere without a count, at the first unread message when followed, and at the end when not", () => {
    // Without a count nothing is marked, also not in a thread that is not followed.
    expect(readStart(complete, "me", { unread: null, followed: true })).toBe(-Infinity);
    expect(readStart(complete, "me", { unread: null, followed: false })).toBe(-Infinity);
    expect(readStart(complete, "me", { unread: 2, followed: true })).toBe(3);
    expect(readStart(complete, "me", { unread: 0, followed: true })).toBe(-Infinity);
    // Not followed or muted: nothing is counted, so the end in view is enough, however the person came there.
    const atEnd = seenAfter(opened, { atEnd: true, from: 5, jumped: true });
    expect(hasReadToEnd(atEnd, readStart(complete, "me", { unread: 0, followed: false }))).toBe(true);
    expect(hasReadToEnd({ ...atEnd, atEnd: false }, readStart(complete, "me", { unread: 0, followed: false }))).toBe(false);
  });

  it("needs the end and every unread message from the first one on in view", () => {
    const jumped = seenAfter(opened, { atEnd: true, from: 5, jumped: true });
    expect(hasReadToEnd(jumped, 3)).toBe(false);
    const up = seenAfter(jumped, { atEnd: false, from: 3, jumped: false });
    expect(hasReadToEnd(up, 3)).toBe(false);
    const down = seenAfter(up, { atEnd: true, from: 5, jumped: false });
    expect(hasReadToEnd(down, 3)).toBe(true);
    expect(hasReadToEnd(down, -Infinity)).toBe(false);
    // The next link leads past messages again.
    expect(hasReadToEnd(seenAfter(down, { atEnd: true, from: 5, jumped: true }), 3)).toBe(false);
  });
});
