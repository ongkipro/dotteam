import type { ConversationDetail, ConversationListItem, Message } from "@dotteam/shared/contracts/conversations";
import { describe, expect, it } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  conversationQueryKeys,
  dropUnconfirmedRooms,
  mayReadByItself,
  openRoomAnew,
  withEarlier,
  withLoadedMeanwhile,
  type OpenRoomReading,
  type RoomListReading,
  type RoomReading,
} from "../../src/app/api/conversations";
import { firstUnreadId, groupMessages } from "../../src/app/features/messages/message-history";
import { connectionChanges } from "../../src/app/features/messages/use-connection";

// TASK-114: the messages an open room holds stay one run without a gap, and
// how they are grouped on the screen.

function message(sequence: number, sender = "ana", createdAt = "2027-01-11T02:30:00Z"): Message {
  return {
    id: `m${sequence}`,
    sequence,
    rootId: null,
    sender: { id: sender, name: sender },
    text: `Text ${sequence}`,
    mentions: [],
    createdAt,
    replyCount: 0,
    tasks: [],
    saved: false,
  };
}
const room = { id: "r1" } as ConversationDetail;
const reading = (from: number, to: number, olderCursor: string | null): OpenRoomReading => ({
  state: "open",
  room,
  items: Array.from({ length: to - from + 1 }, (_, index) => message(from + index)),
  olderCursor,
});
const sequences = (items: readonly Message[]) => items.map(({ sequence }) => sequence);

describe("earlier messages", () => {
  it("go before the held ones and move the start", () => {
    const next = withEarlier(reading(4, 6, "m4"), "m4", { items: [message(2), message(3)], olderCursor: "m2" });
    expect(next).toMatchObject({ state: "open", olderCursor: "m2" });
    expect(sequences((next as OpenRoomReading).items)).toEqual([2, 3, 4, 5, 6]);
  });

  it("are dropped when the room was denied or already holds them", () => {
    const denied = { state: "denied", reason: "gone" } as const;
    const page = { items: [message(3)], olderCursor: null };
    expect(withEarlier(denied, "m4", page)).toBe(denied);
    expect(withEarlier(undefined, "m4", page)).toBeUndefined();
    const moved = reading(3, 6, null);
    expect(withEarlier(moved, "m4", page)).toBe(moved);
  });

  it("survive a refresh that started before they were loaded", () => {
    const merged = withLoadedMeanwhile(reading(4, 8, "m4"), reading(1, 6, null));
    expect(sequences(merged.items)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(merged.olderCursor).toBeNull();
    const fresh = reading(4, 8, "m4");
    expect(withLoadedMeanwhile(fresh, reading(4, 6, "m4"))).toBe(fresh);
    expect(withLoadedMeanwhile(fresh, { state: "denied", reason: "gone" })).toBe(fresh);
  });
});

describe("a refresh and what was loaded while it ran", () => {
  it("never joins two runs over a gap", () => {
    const fresh = reading(10, 14, "m10");
    expect(withLoadedMeanwhile(fresh, reading(1, 6, null))).toBe(fresh);
  });

  it("keeps the way to still earlier messages and takes the refreshed copy of a message", () => {
    const fresh = reading(6, 9, "m6");
    fresh.items = fresh.items.map((item) => (item.sequence === 6 ? { ...item, replyCount: 3, saved: true } : item));
    const merged = withLoadedMeanwhile(fresh, reading(4, 6, "m4"));
    expect(sequences(merged.items)).toEqual([4, 5, 6, 7, 8, 9]);
    expect(merged.olderCursor).toBe("m4");
    expect(merged.items[2]).toMatchObject({ sequence: 6, replyCount: 3, saved: true });
  });
});

type Access = ConversationDetail["access"];
const held = (id: string, access: Access): OpenRoomReading => ({
  ...reading(1, 2, null),
  room: { id, access } as ConversationDetail,
});
const listOf = (...rooms: [string, Access][]): RoomListReading => ({
  state: "open",
  rooms: rooms.map(([id, access]) => ({ id, access }) as ConversationListItem),
});

describe("who may read a room again", () => {
  it("only a member's room refreshes by itself", () => {
    expect(mayReadByItself(undefined)).toBe(true);
    expect(mayReadByItself(held("a", "member"))).toBe(true);
    expect(mayReadByItself(held("a", "oversight"))).toBe(false);
    expect(mayReadByItself({ state: "denied", reason: "gone" })).toBe(false);
    expect(mayReadByItself({ state: "denied", reason: "changed" })).toBe(false);
  });

  it("opening forgets everything but a member's room whose access still holds", () => {
    const kept = (reading: RoomReading, access?: Access) => {
      const client = new QueryClient();
      client.setQueryData(conversationQueryKeys.room("a"), reading);
      openRoomAnew(client, "a", access);
      return client.getQueryData(conversationQueryKeys.room("a")) !== undefined;
    };
    expect(kept(held("a", "member"), "member")).toBe(true);
    expect(kept(held("a", "member"), "oversight")).toBe(false);
    expect(kept(held("a", "oversight"), "oversight")).toBe(false);
    expect(kept(held("a", "oversight"), "member")).toBe(false);
    expect(kept({ state: "denied", reason: "changed" })).toBe(false);
  });
});

describe("rooms that the list does not confirm", () => {
  const NOW = 1_800_000_000_000;
  function client(...rooms: [string, Access][]): QueryClient {
    const queryClient = new QueryClient();
    for (const [id, access] of rooms) {
      queryClient.setQueryData(conversationQueryKeys.room(id), held(id, access), { updatedAt: NOW - 1 });
    }
    return queryClient;
  }
  const of = (queryClient: QueryClient, id: string) => queryClient.getQueryData<RoomReading>(conversationQueryKeys.room(id));

  it("are dropped when they are gone or have another access", () => {
    const queryClient = client(["same", "member"], ["gone", "member"], ["lost", "member"], ["joined", "oversight"]);
    dropUnconfirmedRooms(queryClient, listOf(["same", "member"], ["lost", "oversight"], ["joined", "member"]), NOW);
    expect(of(queryClient, "same")).toMatchObject({ state: "open" });
    for (const id of ["gone", "lost", "joined"]) expect(of(queryClient, id), id).toBeUndefined();
  });

  it("are all dropped when the list is denied", () => {
    const queryClient = client(["a", "member"], ["b", "oversight"]);
    dropUnconfirmedRooms(queryClient, { state: "denied" }, NOW);
    expect([of(queryClient, "a"), of(queryClient, "b")]).toEqual([undefined, undefined]);
  });

  it("show a denial when they are on the screen", () => {
    const queryClient = client(["gone", "member"], ["lost", "member"]);
    for (const id of ["gone", "lost"]) {
      new QueryObserver(queryClient, { queryKey: conversationQueryKeys.room(id), enabled: false }).subscribe(() => {});
    }
    dropUnconfirmedRooms(queryClient, listOf(["lost", "oversight"]), NOW);
    expect(of(queryClient, "gone")).toEqual({ state: "denied", reason: "gone" });
    expect(of(queryClient, "lost")).toEqual({ state: "denied", reason: "changed" });
  });

  it("stay when they were read after the list was asked for", () => {
    const queryClient = client(["new", "member"]);
    dropUnconfirmedRooms(queryClient, listOf(), NOW - 2);
    expect(of(queryClient, "new")).toMatchObject({ state: "open" });
  });
});

describe("a connection that comes back twice", () => {
  it("stays in the wait until the latest read has ended, also when that read fails", async () => {
    const reads: { end: () => void; fail: () => void }[] = [];
    const states: string[] = [];
    const changes = connectionChanges(
      () => new Promise<void>((resolve, reject) => reads.push({ end: resolve, fail: () => reject(new Error("x")) })),
      (state) => states.push(state),
    );
    changes.online();
    changes.offline();
    changes.online();
    reads[0]!.end();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(states).toEqual(["resyncing", "offline", "resyncing"]);
    reads[1]!.fail();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(states.at(-1)).toBe("online");
  });
});

describe("the first unread message", () => {
  const items = [message(1), message(2, "me"), message(3, "budi"), message(4, "me"), message(5)];
  it("counts back over messages of other people only", () => {
    expect(firstUnreadId(items, "me", 0)).toBeNull();
    expect(firstUnreadId(items, "me", 1)).toBe("m5");
    expect(firstUnreadId(items, "me", 2)).toBe("m3");
  });
  it("is the oldest loaded one when more are unread, and none in a room of one's own messages", () => {
    expect(firstUnreadId(items, "me", 9)).toBe("m1");
    expect(firstUnreadId([message(1, "me")], "me", 1)).toBeNull();
  });
});

describe("message groups", () => {
  it("join one person's messages of one minute only", () => {
    const groups = groupMessages(
      [
        message(1, "ana", "2027-01-11T02:30:05Z"),
        message(2, "ana", "2027-01-11T02:30:59Z"),
        message(3, "ana", "2027-01-11T02:31:00Z"),
        message(4, "budi", "2027-01-11T02:31:10Z"),
      ],
      null,
    );
    expect(groups.map(({ messages }) => sequences(messages))).toEqual([[1, 2], [3], [4]]);
    expect(groups.map(({ day }) => day)).toEqual(["2027-01-11", null, null]);
  });

  it("start again at a WIB day and at the unread mark", () => {
    const groups = groupMessages(
      [
        // 23:59 and 00:00 WIB.
        message(1, "ana", "2027-01-11T16:59:59Z"),
        message(2, "ana", "2027-01-11T17:00:00Z"),
        message(3, "ana", "2027-01-11T17:00:01Z"),
      ],
      "m3",
    );
    expect(groups.map(({ day, startsUnread }) => [day, startsUnread])).toEqual([
      ["2027-01-11", false],
      ["2027-01-12", false],
      [null, true],
    ]);
  });
});
