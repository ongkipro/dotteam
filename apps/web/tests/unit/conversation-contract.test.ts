import { createHash } from "node:crypto";
import * as contract from "@dotteam/shared/contracts/conversations";
import { normalizeName } from "@dotteam/shared/contracts/common";
import { patRouteAccess } from "@dotteam/shared/contracts/integrations";
import { SEARCH_TYPES, searchCountsSchema, searchQuerySchema, searchResponseSchema } from "@dotteam/shared/contracts/search";
import { createTaskRequestSchema } from "@dotteam/shared/contracts/tasks";
import { describe, expect, it } from "vitest";
import { z } from "zod";

// TASK-110: the frozen conversation contract (`shared.conversations`, FR-03,
// DEC-033, DEC-036, DEC-039). Room rules are proven by the tasks that build them.

const AT = "2026-12-27T03:00:00Z";
const REVISION = "a".repeat(64);
const ids = (count: number) => Array.from({ length: count }, (_, index) => `user-${index}`);

/** Field name → messages of a refused value; fails when it is accepted. */
function fieldErrors(schema: z.ZodType, value: unknown): Record<string, string[] | undefined> {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  return result.success ? {} : z.flattenError(result.error).fieldErrors;
}

const person = { id: "user-1", name: "Ayu Example" };
const conversation = { id: "room-1", kind: "team", name: "Delivery" };
const message = {
  id: "message-1",
  sequence: 1,
  rootId: null,
  sender: person,
  text: "Hello",
  mentions: [person],
  createdAt: AT,
  replyCount: 0,
  tasks: [{ id: "task-1", title: "Prepare the draft", status: "backlog" }],
  saved: false,
};
const excerpt = { messageId: "message-1", rootId: null, conversation, sender: person, excerpt: "Hello", createdAt: AT };
const room = { id: "room-1", name: "Delivery", access: "member", readOnlyReason: null };
const team = { kind: "team", team: { id: "team-1", name: "Studio" } };
const project = { kind: "project", project: { id: "project-1", name: "Site" } };
const listed = {
  preview: { sender: person, excerpt: "Hello", createdAt: AT },
  unread: { messages: 2, replies: 1 },
};
const opened = { version: 1, allowedActions: { post: true, rename: false, archive: false }, members: [person] };
const teamDetail = { ...room, ...team, ...opened };
const projectDetail = { ...room, ...project, ...opened };
const NO_ACTIONS = { post: false, rename: false, archive: false };
const archivedRoom = { readOnlyReason: "CONVERSATION_ARCHIVED", allowedActions: NO_ACTIONS };
const audience = {
  ok: true,
  project: project.project,
  projectViewerCount: 3,
  source: conversation,
  sourceMemberCount: 2,
  audienceRevision: REVISION,
};
const snapshot = {
  projectId: "project-1",
  ownerUserId: "user-9",
  lifecycle: "active",
  archivedAt: null,
  sourceRoomId: "room-1",
  projectViewerIds: ["user-9", "user-10", "user-2"],
  sourceMemberIds: ["user-2", "user-1"],
} satisfies contract.TaskAudienceSnapshot;

/** One valid value of every request, response and record of the contract. */
const FIXTURES: Record<string, [schema: z.ZodType, ...values: object[]]> = {
  conversationRef: [contract.conversationRefSchema, conversation],
  capabilities: [
    contract.conversationCapabilitiesResponseSchema,
    { ok: true, rooms: true, dms: false, saves: true, taskLinking: true, messageSearch: true },
    { ok: true, rooms: false, dms: false, saves: false, taskLinking: false, messageSearch: false },
  ],
  listQuery: [contract.conversationListQuerySchema, {}, { teamId: "team-1" }, { projectId: "project-1" }],
  listItem: [
    contract.conversationListItemSchema,
    { ...room, ...team, ...listed },
    { ...room, ...project, ...listed, readOnlyReason: "PROJECT_CLOSED" },
    { ...room, ...team, preview: null, unread: { messages: 0, replies: 0 } },
    { ...room, ...team, access: "oversight", preview: null, unread: null },
  ],
  list: [contract.conversationListResponseSchema, { ok: true, items: [{ ...room, ...team, ...listed }], nextCursor: null }],
  detail: [contract.conversationDetailSchema, teamDetail, projectDetail],
  detailResponse: [contract.conversationDetailResponseSchema, { ok: true, conversation: teamDetail }],
  open: [
    contract.openConversationRequestSchema,
    { kind: "team", teamId: "team-1", name: "Delivery" },
    { kind: "project", projectId: "project-1" },
  ],
  openResponse: [
    contract.openConversationResponseSchema,
    { ok: true, conversation: teamDetail, mutationId: "mutation-1" },
    { ok: true, conversation: { ...teamDetail, ...archivedRoom }, mutationId: null },
  ],
  rename: [contract.renameConversationRequestSchema, { name: "Delivery", expectedVersion: 1 }],
  archive: [contract.archiveConversationRequestSchema, { expectedVersion: 1 }],
  command: [contract.conversationCommandResponseSchema, { ok: true, conversation: teamDetail, version: 2, mutationId: "mutation-1" }],
  historyQuery: [contract.messageHistoryQuerySchema, {}, { rootId: "message-1", around: "message-2", limit: "50" }],
  taskChip: [contract.messageTaskChipSchema, message.tasks[0]!],
  message: [contract.messageSchema, message, { ...message, rootId: "message-0", replyCount: null, saved: true }],
  subscription: [contract.threadSubscriptionSchema, { choice: null, version: 0 }, { choice: "mute", version: 3 }],
  history: [
    contract.messageHistoryResponseSchema,
    { ok: true, items: [], olderCursor: null, newerCursor: null, highWater: null, thread: null },
    {
      ok: true,
      items: [message],
      olderCursor: "message-1",
      newerCursor: "message-1",
      highWater: { messageId: "message-4", sequence: 4 },
      thread: { root: message, subscription: { choice: "follow", version: 1 }, unreadReplies: 2 },
    },
    { ok: true, items: [], olderCursor: null, newerCursor: null, highWater: null, thread: { root: message, subscription: null, unreadReplies: null } },
    { ok: true, items: [], olderCursor: null, newerCursor: null, highWater: null, thread: { root: message, subscription: { choice: null, version: 0 }, unreadReplies: 0 } },
  ],
  send: [contract.sendMessageRequestSchema, { text: "Hello" }, { text: "Hello", rootId: "message-1", mentionUserIds: ["user-1"] }],
  sendResponse: [contract.sendMessageResponseSchema, { ok: true, messageId: "message-1", sequence: 1, mutationId: "mutation-1" }],
  progress: [contract.messageProgressRequestSchema, { messageId: "message-1" }],
  progressResponse: [contract.messageProgressResponseSchema, { ok: true, lastReadSequence: 1 }],
  subscribe: [contract.threadSubscriptionRequestSchema, { choice: "follow", expectedVersion: 0 }, { choice: "mute", expectedVersion: 2 }],
  subscribeResponse: [contract.threadSubscriptionResponseSchema, { ok: true, subscription: { choice: "follow", version: 1 } }],
  save: [contract.messageSaveRequestSchema, {}],
  saveResponse: [contract.messageSaveResponseSchema, { ok: true, saved: true }, { ok: true, saved: false }],
  saved: [contract.savedMessageSchema, { ...excerpt, savedAt: AT }],
  savedList: [contract.savedMessageListResponseSchema, { ok: true, items: [{ ...excerpt, savedAt: AT }], count: 1, nextCursor: null }],
  audienceQuery: [contract.taskAudienceQuerySchema, { sourceMessageId: "message-1" }],
  audience: [
    contract.taskAudienceResponseSchema,
    audience,
  ],
  audienceSnapshot: [contract.taskAudienceSnapshotSchema, snapshot],
  createTask: [
    contract.createTaskFromMessageRequestSchema,
    { title: "Prepare the draft" },
    { title: "Prepare the draft", sourceMessageId: "message-1", audienceRevision: REVISION },
  ],
  taskSource: [
    contract.taskSourceResponseSchema,
    { ok: true, source: null },
    { ok: true, source: { messageId: "message-2", rootId: "message-1", conversation } },
  ],
  searchQuery: [contract.messageSearchQuerySchema, { type: "message", q: "hello" }],
  searchItem: [contract.messageSearchItemSchema, { kind: "message", ...excerpt }],
  search: [contract.messageSearchResponseSchema, { ok: true, items: [{ kind: "message", ...excerpt }], count: 1, nextCursor: null }],
};

describe("schema fixtures", () => {
  it("covers every object schema the contract exports", () => {
    const covered = new Set(Object.values(FIXTURES).map(([schema]) => schema));
    const missing = Object.entries(contract)
      .filter(([name, value]) => name.endsWith("Schema") && !covered.has(value as z.ZodType))
      .map(([name]) => name);
    expect(missing).toEqual(["messageTextSchema"]);
  });

  it.each(Object.entries(FIXTURES))("%s accepts its fixtures and refuses an unknown field at every level", (_, [schema, ...values]) => {
    for (const value of values) {
      expect(schema.safeParse(value).error).toBeUndefined();
      for (const changed of withUnknownField(value)) {
        expect(schema.safeParse(changed).success, JSON.stringify(changed)).toBe(false);
      }
    }
  });

  it.each(Object.entries(FIXTURES))("%s can be published as JSON Schema by the OpenAPI generator", (_, [schema]) => {
    expect(z.toJSONSchema(schema, { io: "input" })).toBeTypeOf("object");
  });
});

/** Copies of a value, each with one unknown field in one of its objects. */
function withUnknownField(value: object): object[] {
  const nested = Object.entries(value).flatMap(([key, child]: [string, unknown]) =>
    typeof child === "object" && child !== null
      ? withUnknownField(child).map((changed) => {
          const copy = structuredClone(value) as Record<string, unknown>;
          copy[key] = changed;
          return Array.isArray(value) ? Object.values(copy) : copy;
        })
      : [],
  );
  return Array.isArray(value) ? nested : [{ ...value, unknown: true }, ...nested];
}

describe("frozen names and limits", () => {
  it("keeps every enum, limit and reason", () => {
    expect(contract.CONVERSATION_KINDS).toEqual(["team", "project"]);
    expect(contract.CONVERSATION_STORED_KINDS).toEqual(["team", "project", "dm"]);
    expect(contract.CONVERSATION_FLAGS).toEqual(["rooms", "saves", "taskLinking", "messageSearch"]);
    expect(contract.CONVERSATION_ACCESS).toEqual(["member", "oversight"]);
    expect(contract.THREAD_SUBSCRIPTION_CHOICES).toEqual(["follow", "mute"]);
    expect(contract.MESSAGE_NOTIFICATION_KINDS).toEqual(["message_mentioned", "message_replied"]);
    expect(contract.CONVERSATION_RATE_LIMITS).toEqual({
      message_send: { max: 30, windowSeconds: 60 },
      team_room_create: { max: 10, windowSeconds: 3600 },
    });
    expect(Object.keys(contract.CONVERSATION_RATE_LIMITS)).toEqual([...contract.CONVERSATION_RATE_BUCKETS]);
    expect(contract.CONVERSATION_REJECTION_REASONS).toEqual({
      archived: "CONVERSATION_ARCHIVED",
      projectClosed: "PROJECT_CLOSED",
      projectDiscussion: "PROJECT_DISCUSSION",
    });
    expect(contract.MESSAGE_FRESHNESS_SECONDS).toBe(30);
    expect(contract.MESSAGE_WORKLOAD_ENVELOPE).toEqual({
      organizations: 1,
      teams: 10,
      users: 50,
      projects: 100,
      activeProjects: 25,
      concurrentSessions: 20,
      messages: 50_000,
      readP95Ms: 750,
      mutationP95Ms: 1500,
    });
  });

  it("discloses both halves of retained history", () => {
    expect(contract.RETAINED_HISTORY_DISCLOSURE).toBe(
      "People who join this team later can read all earlier messages in this channel. People who leave the team lose access.",
    );
  });

  it("reports one capability per flag and never direct messages", () => {
    const schema = contract.conversationCapabilitiesResponseSchema;
    const capabilities = FIXTURES.capabilities![1]!;
    expect(Object.keys(schema.shape).sort()).toEqual(["ok", "dms", ...contract.CONVERSATION_FLAGS].sort());
    for (const flag of ["dms", ...contract.CONVERSATION_FLAGS]) {
      expect(fieldErrors(schema, { ...capabilities, [flag]: undefined })).toHaveProperty(flag);
    }
    expect(fieldErrors(schema, { ...capabilities, dms: true })).toHaveProperty("dms");
  });

  it.each<[string, z.ZodType, object]>([
    ["open a direct message", contract.openConversationRequestSchema, { kind: "dm", userId: "user-2" }],
    ["open a channel without a name", contract.openConversationRequestSchema, { kind: "team", teamId: "team-1" }],
    ["open a channel of a project", contract.openConversationRequestSchema, { kind: "team", teamId: "team-1", name: "Delivery", projectId: "project-1" }],
    ["open a discussion of a team", contract.openConversationRequestSchema, { kind: "project", projectId: "project-1", teamId: "team-1" }],
    ["open a discussion with its own name", contract.openConversationRequestSchema, { kind: "project", projectId: "project-1", name: "Own name" }],
    ["list rooms of a team and a project", contract.conversationListQuerySchema, { teamId: "team-1", projectId: "project-1" }],
    ["name a direct message", contract.conversationRefSchema, { ...conversation, kind: "dm" }],
    ["list a direct message", contract.conversationListItemSchema, { ...room, ...team, ...listed, kind: "dm" }],
    ["list a channel as a discussion", contract.conversationListItemSchema, { ...room, ...team, ...listed, kind: "project" }],
    ["list a discussion as a channel", contract.conversationListItemSchema, { ...room, ...project, ...listed, kind: "team" }],
    ["show a direct message", contract.conversationDetailSchema, { ...teamDetail, kind: "dm" }],
    ["show a channel as a discussion", contract.conversationDetailSchema, { ...teamDetail, kind: "project" }],
    ["ask for the audience without a source", contract.taskAudienceQuerySchema, {}],
    ["ask for the audience of an empty source", contract.taskAudienceQuerySchema, { sourceMessageId: "" }],
    ["ask for the audience of a blank source", contract.taskAudienceQuerySchema, { sourceMessageId: "   " }],
    ["answer an audience with a malformed revision", contract.taskAudienceResponseSchema, { ...audience, audienceRevision: "A".repeat(64) }],
    ["answer a negative viewer count", contract.taskAudienceResponseSchema, { ...audience, projectViewerCount: -1 }],
    ["answer a negative source member count", contract.taskAudienceResponseSchema, { ...audience, sourceMemberCount: -1 }],
    ["search messages without the type", contract.messageSearchQuerySchema, { q: "hello" }],
    ["find a task as a message", contract.messageSearchItemSchema, { kind: "task", ...excerpt }],
    ["reply to an empty root", contract.sendMessageRequestSchema, { text: "Hello", rootId: "" }],
    ["reply to a blank root", contract.sendMessageRequestSchema, { text: "Hello", rootId: "   " }],
  ])("does not %s", (_, schema, value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });

  it.each<[string, z.ZodType, object]>([
    ["open", contract.openConversationRequestSchema, { kind: "team", teamId: "team-1" }],
    ["rename", contract.renameConversationRequestSchema, { expectedVersion: 1 }],
  ])("trims a channel name on %s and keeps it one line of at most 120 characters", (_, schema, request) => {
    const parse = (name: string) => schema.safeParse({ ...request, name });
    expect(parse(`  ${"n".repeat(120)}  `).data).toEqual({ ...request, name: "n".repeat(120) });
    expect(parse("Größe 😀").success).toBe(true);
    for (const name of ["", "   ", "n".repeat(121), "\u0000", "a\tb", "a\nb", "a\rb", "a\u001bb", "a\u007fb", "a\u0085b", "a\u2028b", "a\ud800b", "a\udc00b"]) {
      expect(parse(name).success, JSON.stringify(name)).toBe(false);
    }
  });

  it.each([0, -1, 1.5, "1", undefined])("refuses the version %j for a room command", (expectedVersion) => {
    expect(fieldErrors(contract.archiveConversationRequestSchema, { expectedVersion })).toHaveProperty("expectedVersion");
    expect(fieldErrors(contract.renameConversationRequestSchema, { name: "Delivery", expectedVersion })).toHaveProperty("expectedVersion");
  });
});

describe("room state", () => {
  const listItem = (value: object) => contract.conversationListItemSchema.safeParse(value).success;
  const detail = (value: object) => contract.conversationDetailSchema.safeParse(value).success;
  const act = (allowed: object) => ({ allowedActions: { ...NO_ACTIONS, ...allowed } });

  it("shows no preview and no unread count under oversight, and oversight of team channels only", () => {
    const seen = { ...room, ...team, access: "oversight", preview: null, unread: null };
    expect(listItem(seen)).toBe(true);
    expect(listItem({ ...seen, preview: listed.preview })).toBe(false);
    expect(listItem({ ...seen, unread: listed.unread })).toBe(false);
    expect(listItem({ ...seen, unread: { messages: 0, replies: 0 } })).toBe(false);
    expect(listItem({ ...room, ...project, access: "oversight", preview: null, unread: null })).toBe(false);
    expect(detail({ ...projectDetail, access: "oversight", ...act({}) })).toBe(false);
  });

  it("gives each kind of room its own read-only reason", () => {
    for (const [reason, inTeam, inProject] of [
      ["CONVERSATION_ARCHIVED", true, false],
      ["PROJECT_CLOSED", false, true],
      ["PROJECT_DISCUSSION", false, false],
    ] as const) {
      expect(listItem({ ...room, ...team, ...listed, readOnlyReason: reason })).toBe(inTeam);
      expect(listItem({ ...room, ...project, ...listed, readOnlyReason: reason })).toBe(inProject);
      expect(detail({ ...teamDetail, ...act({}), readOnlyReason: reason })).toBe(inTeam);
      expect(detail({ ...projectDetail, ...act({}), readOnlyReason: reason })).toBe(inProject);
    }
  });

  it.each<[string, object, { post: boolean; rename: boolean; archive: boolean }]>([
    ["an open channel", teamDetail, { post: true, rename: true, archive: true }],
    ["an open channel under oversight", { ...teamDetail, access: "oversight" }, { post: false, rename: true, archive: true }],
    ["an archived channel", { ...teamDetail, readOnlyReason: "CONVERSATION_ARCHIVED" }, NO_ACTIONS],
    ["an archived channel under oversight", { ...teamDetail, access: "oversight", readOnlyReason: "CONVERSATION_ARCHIVED" }, NO_ACTIONS],
    ["an open discussion", projectDetail, { post: true, rename: false, archive: false }],
    ["a closed discussion", { ...projectDetail, readOnlyReason: "PROJECT_CLOSED" }, NO_ACTIONS],
  ])("offers in %s only the actions it can allow", (_, value, possible) => {
    expect(detail({ ...value, ...act({}) })).toBe(true);
    for (const [action, allowed] of Object.entries(possible)) {
      expect(detail({ ...value, ...act({ [action]: true }) }), action).toBe(allowed);
    }
  });
});

describe("message text", () => {
  const send = (text: string) => contract.sendMessageRequestSchema.safeParse({ text });

  it("stores the trimmed text and counts code points after the trim", () => {
    expect(send("  line one\n\tline two \n").data?.text).toBe("line one\n\tline two");
    // One code point, two UTF-16 units.
    expect(send(` ${"😀".repeat(4000)} `).data?.text).toBe("😀".repeat(4000));
    expect(fieldErrors(contract.sendMessageRequestSchema, { text: "😀".repeat(4001) })).toEqual({
      text: ["Use at most 4000 characters."],
    });
    expect(send("a".repeat(4000)).success).toBe(true);
    expect(send("a".repeat(4001)).success).toBe(false);
  });

  it.each(["", "   ", "\n\t\u00a0"])("refuses blank text %j", (text) => {
    expect(fieldErrors(contract.sendMessageRequestSchema, { text }).text).toEqual(["Write a message."]);
  });

  it("refuses control characters and lone surrogates", () => {
    for (const text of ["a\u0000b", "a\u0007b", "a\u001bb", "a\u007fb", "a\ud800b", "a\udc00b"]) {
      expect(send(text).success, JSON.stringify(text)).toBe(false);
    }
  });

  it("is found by the normalized query of the present search", () => {
    const text = send("  Ｒｅｖｉｅｗ   THE\nDraft ").data!.text;
    const { q } = contract.messageSearchQuerySchema.parse({ type: "message", q: " Ｒｅｖｉｅｗ the\n DRAFT " });
    expect(q).toBe("review the draft");
    expect(normalizeName(text)).toBe(q);
  });

  it.each<[string, z.ZodType, (text: string) => object]>([
    ["room preview", contract.conversationListItemSchema, (text) => ({ ...room, ...team, ...listed, preview: { ...listed.preview, excerpt: text } })],
    ["saved message", contract.savedMessageSchema, (text) => ({ ...excerpt, savedAt: AT, excerpt: text })],
    ["search result", contract.messageSearchItemSchema, (text) => ({ kind: "message", ...excerpt, excerpt: text })],
  ])("bounds the excerpt of a %s at 200 code points", (_, schema, value) => {
    expect(schema.safeParse(value("😀".repeat(200))).success).toBe(true);
    expect(schema.safeParse(value("😀".repeat(201))).success).toBe(false);
  });
});

describe("mentions", () => {
  const send = (mentionUserIds?: string[]) => contract.sendMessageRequestSchema.safeParse({ text: "Hello", mentionUserIds });

  it("removes duplicate ids before the limit of 20 is checked", () => {
    expect(send([...ids(20), "user-0"]).data?.mentionUserIds).toEqual(ids(20));
    expect(fieldErrors(contract.sendMessageRequestSchema, { text: "Hello", mentionUserIds: ids(21) })).toEqual({
      mentionUserIds: ["Mention at most 20 people."],
    });
  });

  it("bounds the sent list with its duplicates at 1,000", () => {
    expect(send(Array<string>(1000).fill("user-0")).data?.mentionUserIds).toEqual(["user-0"]);
    expect(send(Array<string>(1001).fill("user-0")).success).toBe(false);
  });

  it("mentions nobody by default and refuses an empty or blank id", () => {
    expect(send().data?.mentionUserIds).toEqual([]);
    expect(send([""]).success).toBe(false);
    expect(send(["   "]).success).toBe(false);
  });
});

describe("history window", () => {
  const query = (value: object) => contract.messageHistoryQuerySchema.safeParse(value);

  it("defaults to 30 messages and allows 50", () => {
    expect(query({}).data).toEqual({ limit: 30 });
    expect(query({ limit: "50" }).data?.limit).toBe(50);
    for (const limit of ["0", "51", "100", "030", "1.5", "all"]) {
      expect(fieldErrors(contract.messageHistoryQuerySchema, { limit })).toEqual({
        limit: ["Limit must be a whole number from 1 to 50."],
      });
    }
  });

  it("takes at most one window message, in a room and in a thread", () => {
    for (const anchor of ["before", "after", "around"]) {
      expect(query({ rootId: "message-1", [anchor]: "message-2" }).success).toBe(true);
      expect(query({ [anchor]: "message-2" }).success).toBe(true);
    }
    for (const [first, second] of [["before", "after"], ["after", "around"], ["before", "around"]] as const) {
      expect(fieldErrors(contract.messageHistoryQuerySchema, { [first]: "message-1", [second]: "message-2" })).toHaveProperty("around");
    }
  });
});

describe("progress and subscription", () => {
  it("names a message, never a sequence number", () => {
    const schema = contract.messageProgressRequestSchema;
    for (const value of [{}, { messageId: "" }, { messageId: "   " }]) {
      expect(fieldErrors(schema, value)).toHaveProperty("messageId");
    }
    expect(schema.safeParse({ sequence: 4 }).success).toBe(false);
    expect(schema.safeParse({ messageId: 4 }).success).toBe(false);
    expect(schema.safeParse({ messageId: "message-4", sequence: 4 }).success).toBe(false);
  });

  it("accepts version 0 for the first follow and the first mute only as a whole number of 0 or more", () => {
    const schema = contract.threadSubscriptionRequestSchema;
    expect(schema.safeParse({ choice: "follow", expectedVersion: 0 }).success).toBe(true);
    expect(schema.safeParse({ choice: "mute", expectedVersion: 0 }).success).toBe(true);
    for (const expectedVersion of [-1, 0.5, "0", undefined]) {
      expect(fieldErrors(schema, { choice: "follow", expectedVersion })).toHaveProperty("expectedVersion");
    }
    expect(fieldErrors(schema, { choice: null, expectedVersion: 1 })).toHaveProperty("choice");
    expect(schema.safeParse({ choice: "follow", expectedVersion: 0, conversationId: "room-1" }).success).toBe(false);
  });

  it("answers with the position of a real message", () => {
    expect(contract.messageProgressResponseSchema.safeParse({ ok: true, lastReadSequence: 0 }).success).toBe(false);
  });

  it("counts replies on top-level messages only", () => {
    expect(contract.messageSchema.safeParse({ ...message, replyCount: null }).success).toBe(false);
    expect(contract.messageSchema.safeParse({ ...message, rootId: "message-0", replyCount: 0 }).success).toBe(false);
  });

  it("never leaves the choice or the unread count out of a thread read", () => {
    const [schema, , , read] = FIXTURES.history!;
    expect(schema.safeParse(read).success).toBe(true);
    expect(schema.safeParse({ ...read, thread: { root: message, unreadReplies: 0 } }).success).toBe(false);
    expect(schema.safeParse({ ...read, thread: { root: message, subscription: null } }).success).toBe(false);
    for (const [unreadReplies, valid] of [[null, true], [0, true], [-1, false], [1.5, false], ["1", false]] as const) {
      expect(schema.safeParse({ ...read, thread: { root: message, subscription: null, unreadReplies } }).success, String(unreadReplies)).toBe(valid);
    }
  });

  it("shows version 0 exactly when there is no choice", () => {
    expect(contract.threadSubscriptionSchema.safeParse({ choice: null, version: 1 }).success).toBe(false);
    for (const choice of contract.THREAD_SUBSCRIPTION_CHOICES) {
      expect(contract.threadSubscriptionSchema.safeParse({ choice, version: 0 }).success, choice).toBe(false);
    }
  });
});

describe("task audience", () => {
  const CANONICAL = "v1|project-1|user-9|active||room-1|user-10,user-2,user-9|user-1,user-2";
  const digest = (value: contract.TaskAudienceSnapshot) =>
    createHash("sha256").update(contract.taskAudienceCanonicalString(value), "utf8").digest("hex");

  it("serializes one snapshot to the same text and digest in any order", () => {
    expect(contract.taskAudienceCanonicalString(snapshot)).toBe(CANONICAL);
    const reordered = {
      ...snapshot,
      projectViewerIds: ["user-2", "user-9", "user-10", "user-2"],
      sourceMemberIds: ["user-1", "user-2", "user-1"],
    };
    expect(contract.taskAudienceCanonicalString(reordered)).toBe(CANONICAL);
    expect(digest(snapshot)).toBe("496dde12844e439229e13a85c295f217800ba44e1089e587afa9262300f2d16b");
  });

  it("leaves the read lists as they were", () => {
    const read = structuredClone(snapshot);
    contract.taskAudienceCanonicalString(read);
    expect(read).toEqual(snapshot);
  });

  it("sorts by code unit, not by locale", () => {
    const mixed = ["a", "B", "_", "b"];
    expect(contract.taskAudienceCanonicalString({ ...snapshot, projectViewerIds: mixed, sourceMemberIds: mixed })).toMatch(
      /\|B,_,a,b\|B,_,a,b$/,
    );
  });

  it("writes the archive time itself", () => {
    expect(contract.taskAudienceCanonicalString({ ...snapshot, archivedAt: AT })).toContain(`|active|${AT}|room-1|`);
  });

  it.each<[string, Partial<contract.TaskAudienceSnapshot>]>([
    ["another project", { projectId: "project-2" }],
    ["another project owner", { ownerUserId: "user-2" }],
    ["another lifecycle", { lifecycle: "on_hold" }],
    ["an archived project", { archivedAt: AT }],
    ["another room", { sourceRoomId: "room-2" }],
    ["a viewer swapped at the same count", { projectViewerIds: ["user-9", "user-10", "user-3"] }],
    ["a source member swapped at the same count", { sourceMemberIds: ["user-3", "user-1"] }],
    ["a person moved between the lists", { projectViewerIds: ["user-10", "user-2"], sourceMemberIds: ["user-2", "user-1", "user-9"] }],
  ])("changes the digest for %s", (_, change) => {
    expect(digest({ ...snapshot, ...change })).not.toBe(digest(snapshot));
  });

  it.each(["projectViewerIds", "sourceMemberIds"])("holds at most 250 different ids in %s", (list) => {
    const schema = contract.taskAudienceSnapshotSchema;
    expect(schema.safeParse({ ...snapshot, [list]: [...ids(250), "user-0"] }).success).toBe(true);
    expect(fieldErrors(schema, { ...snapshot, [list]: ids(251) })).toEqual({ [list]: [contract.TASK_AUDIENCE_TOO_LARGE_MESSAGE] });
    expect(() => contract.taskAudienceCanonicalString({ ...snapshot, [list]: ids(251) })).toThrow(z.ZodError);
  });

  it.each(["projectId", "ownerUserId", "sourceRoomId", "projectViewerIds", "sourceMemberIds"])(
    "serializes no separator and no empty id in %s",
    (field) => {
      for (const id of ["a|b", "a,b", ""]) {
        const change = { [field]: field.endsWith("Ids") ? [id] : id };
        expect(() => contract.taskAudienceCanonicalString({ ...snapshot, ...change }), id).toThrow(z.ZodError);
      }
    },
  );

  it.each([
    { archivedAt: "" },
    { archivedAt: "2026-12-27 03:00:00" },
    { archivedAt: `${AT}|user-1` },
    { lifecycle: "archived" },
    { lifecycle: "active|user-1" },
  ])("serializes no malformed project state %j", (change) => {
    const malformed = { ...snapshot, ...change } as contract.TaskAudienceSnapshot;
    expect(() => contract.taskAudienceCanonicalString(malformed)).toThrow(z.ZodError);
  });
});

describe("task creation from a message", () => {
  const schema = contract.createTaskFromMessageRequestSchema;
  const task = { title: "Prepare the draft" };

  it("takes both source fields or neither", () => {
    expect(schema.safeParse({ ...task, sourceMessageId: "message-1", audienceRevision: REVISION }).success).toBe(true);
    expect(fieldErrors(schema, { ...task, sourceMessageId: "message-1" })).toEqual({
      audienceRevision: [contract.TASK_SOURCE_PAIR_MESSAGE],
    });
    expect(fieldErrors(schema, { ...task, audienceRevision: REVISION })).toEqual({
      sourceMessageId: [contract.TASK_SOURCE_PAIR_MESSAGE],
    });
  });

  it.each(["A".repeat(64), "g".repeat(64), "a".repeat(63), "a".repeat(65), ""])("refuses the malformed revision %j", (audienceRevision) => {
    expect(fieldErrors(schema, { ...task, sourceMessageId: "message-1", audienceRevision })).toHaveProperty("audienceRevision");
  });

  it.each([["", REVISION], ["", ""], ["   ", REVISION]])("refuses the source message %j with the revision %j", (sourceMessageId, audienceRevision) => {
    expect(fieldErrors(schema, { ...task, sourceMessageId, audienceRevision })).toHaveProperty("sourceMessageId");
  });

  it("parses a request without a source exactly as before, so stored receipts still match", () => {
    const request = {
      ...task,
      description: "Details",
      priority: 1,
      startDate: "2026-12-28",
      dueDate: "2026-12-29",
      assigneeUserId: "user-1",
      reviewerUserId: null,
    };
    for (const value of [task, request]) {
      expect(JSON.stringify(schema.parse(value))).toBe(JSON.stringify(createTaskRequestSchema.parse(value)));
    }
  });

  it("keeps the rules of the existing request", () => {
    expect(fieldErrors(schema, { ...task, startDate: "2026-12-29", dueDate: "2026-12-28" })).toHaveProperty("dueDate");
    expect(fieldErrors(schema, { ...task, assigneeUserId: "user-1", reviewerUserId: "user-1" })).toHaveProperty("reviewerUserId");
  });
});

describe("legacy readers", () => {
  it("keeps the source fields out of the request that tokens, CLI and MCP use", () => {
    const source = { sourceMessageId: "message-1", audienceRevision: REVISION };
    for (const fields of [source, { sourceMessageId: "message-1" }, { audienceRevision: REVISION }]) {
      expect(createTaskRequestSchema.safeParse({ title: "Prepare the draft", ...fields }).success).toBe(false);
    }
  });

  it("keeps the present search types, items and counts", () => {
    expect(SEARCH_TYPES).toEqual(["all", "project", "task", "milestone", "update", "handover"]);
    expect(Object.keys(searchCountsSchema.shape)).toEqual(["all", "project", "task", "milestone", "update", "handover"]);
    expect(searchQuerySchema.safeParse({ q: "hello", type: "message" }).success).toBe(false);
    const counts = { all: 0, project: 0, task: 0, milestone: 0, update: 0, handover: 0 };
    expect(searchResponseSchema.safeParse({ ok: true, items: [], counts, nextCursor: null }).success).toBe(true);
    expect(searchResponseSchema.safeParse({ ok: true, items: [{ kind: "message", ...excerpt }], counts, nextCursor: null }).success).toBe(false);
  });

  it("gives message search the query bounds of the present search", () => {
    const search = (q: string) => contract.messageSearchQuerySchema.safeParse({ type: "message", q });
    for (const q of ["a", "  a  ", "   "]) {
      expect(search(q).success, JSON.stringify(q)).toBe(false);
    }
    expect(search("ab").success).toBe(true);
    expect(search("a".repeat(120)).success).toBe(true);
    expect(search("a".repeat(121)).success).toBe(false);
    expect(contract.messageSearchQuerySchema.safeParse({ type: "all", q: "hello" }).success).toBe(false);
  });

  it.each([
    "GET /api/v1/conversations/capabilities",
    "GET /api/v1/conversations",
    "POST /api/v1/conversations",
    "GET /api/v1/conversations/:id",
    "PATCH /api/v1/conversations/:id",
    "POST /api/v1/conversations/:id/archive",
    "GET /api/v1/conversations/:id/messages",
    "POST /api/v1/conversations/:id/messages",
    "POST /api/v1/conversations/:id/read",
    "POST /api/v1/messages/:rootId/read",
    "POST /api/v1/messages/:rootId/subscription",
    "GET /api/v1/messages/saved",
    "PUT /api/v1/messages/:id/save",
    "DELETE /api/v1/messages/:id/save",
    "GET /api/v1/projects/:projectId/task-audience",
    "GET /api/v1/tasks/:taskId/source",
  ])("opens %s to no token scope", (route) => {
    expect(patRouteAccess(route)).toBeNull();
  });
});
