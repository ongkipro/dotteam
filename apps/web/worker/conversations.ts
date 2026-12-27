import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  conversationListQuerySchema,
  messageHistoryQuerySchema,
  type ConversationCommandResponse,
  type ConversationDetailResponse,
  type ConversationFlag,
  type ConversationListResponse,
  type MessageProgressResponse,
  type MessageSaveResponse,
  type OpenConversationResponse,
  type SavedMessageListResponse,
  type SendMessageResponse,
  type ThreadSubscriptionResponse,
} from "@dotteam/shared/contracts/conversations";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { conversationCapabilities, readConversationFlags } from "../src/lib/conversations/conversation-flags";
import {
  chooseThreadSubscription,
  readRoomThrough,
  readThreadThrough,
  type PersonalStateRefusal,
  type PersonalStateRequest,
} from "../src/lib/conversations/message-progress";
import { readMessageHistory } from "../src/lib/conversations/message-read";
import {
  SAVED_MESSAGE_LIST_RESOURCE,
  SAVED_MESSAGE_LIST_SORT,
  listSavedMessages,
  removeMessageSave,
  saveMessage,
} from "../src/lib/conversations/message-save";
import { sendMessage } from "../src/lib/conversations/message-send";
import {
  archiveRoom,
  openRoom,
  renameRoom,
  type ConversationCommand,
  type ConversationRefusal,
  type RoomCommand,
  type RoomCommandOutcome,
} from "../src/lib/conversations/room-commands";
import {
  CONVERSATION_LIST_RESOURCE,
  CONVERSATION_LIST_SORT,
  listConversations,
  readConversation,
} from "../src/lib/conversations/room-read";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { readTextKeyedPage } from "./teams";

// Messages routes (`api.conversations`, TASK-112, FR-03, AC-21, DEC-033,
// DEC-036, DEC-039). `worker/index.ts` mounts this sub-app at `/api/v1` after
// the member gate, so every path here is relative to `/api/v1`, for
// `/conversations/...` and `/messages/...`. None is in
// `PAT_SCOPE_ROUTES`: every token gets `403` at the gate, whatever the flags.
// Then each handler answers in the order of `HM-R2`: flag `404`, request
// `422`, room `404`. Room access has no check of its own here: the statements
// of `src/lib/conversations` decide it, so an absent and a hidden room, and
// one lost during the request, give the same answer. The room commands
// (`api.conversation-rooms`, TASK-194) and the send (`api.messages`, TASK-189)
// are one guarded write each, which decides access, receipt, version, room
// state and rate limit in that order. Read progress and follow or mute
// (TASK-113) are one conditional statement each, without `Idempotency-Key`; so
// are the personal saves (TASK-115), which have their own flag.

export const conversationsApi = new Hono<WorkerEnv>();

export const CONVERSATION_CAPABILITIES_PATH = "/conversations/capabilities" as const;
export const CONVERSATIONS_PATH = "/conversations" as const;
export const CONVERSATION_PATH = "/conversations/:conversationId" as const;
export const CONVERSATION_ARCHIVE_PATH = "/conversations/:conversationId/archive" as const;
export const CONVERSATION_MESSAGES_PATH = "/conversations/:conversationId/messages" as const;
export const CONVERSATION_READ_PATH = "/conversations/:conversationId/read" as const;
export const THREAD_READ_PATH = "/messages/:rootId/read" as const;
export const THREAD_SUBSCRIPTION_PATH = "/messages/:rootId/subscription" as const;
export const SAVED_MESSAGES_PATH = "/messages/saved" as const;
export const MESSAGE_SAVE_PATH = "/messages/:messageId/save" as const;

type RoomHandler = (c: Context<WorkerEnv>) => Promise<Response>;

/** Runs `handler` only while `flag` is on; otherwise the route answers like an unknown one. */
export function whileFlagOn(flag: ConversationFlag, handler: RoomHandler): RoomHandler {
  return async (c) =>
    readConversationFlags(c.env.HYBRID_MESSAGES).has(flag) ? handler(c) : apiError(c, "NOT_FOUND");
}

function invalidQuery(c: Context<WorkerEnv>, error: z.ZodError): Response {
  return apiError(c, "VALIDATION_FAILED", { fieldErrors: z.flattenError(error).fieldErrors as FieldErrors });
}

/** `GET /api/v1/conversations/capabilities`: `200` for every session; it grants nothing. */
conversationsApi.get(CONVERSATION_CAPABILITIES_PATH, (c) =>
  c.json(conversationCapabilities(c.env.HYBRID_MESSAGES), 200),
);

/** `GET /api/v1/conversations?teamId|projectId&cursor&limit`: the rooms the actor reads now. */
conversationsApi.get(
  CONVERSATIONS_PATH,
  whileFlagOn("rooms", async (c) => {
    // `readTextKeyedPage` reads these two; every other field is judged by the strict schema.
    const filters = { ...c.req.query() };
    delete filters.limit;
    delete filters.cursor;
    const parsed = conversationListQuerySchema.safeParse(filters);
    if (!parsed.success) {
      return invalidQuery(c, parsed.error);
    }
    const query = parsed.data;
    const actorId = c.get("principal").user.id;
    const page = await readTextKeyedPage(c, {
      actorId,
      resource: CONVERSATION_LIST_RESOURCE,
      filters: { teamId: query.teamId, projectId: query.projectId },
      sort: CONVERSATION_LIST_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const rooms = await listConversations(c.env.DB, actorId, {
      query,
      after: page.after,
      fetchLimit: page.page.fetchLimit,
    });
    const listed = await page.page.toPage(rooms, ({ position }) => position);
    const body: ConversationListResponse = { ...listed, items: listed.items.map(({ item }) => item) };
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/conversations/:conversationId`: the room, its members and the actor's actions; no message text. */
conversationsApi.get(
  CONVERSATION_PATH,
  whileFlagOn("rooms", async (c) => {
    const conversation = await readConversation(
      c.env.DB,
      c.get("principal").user.id,
      c.req.param("conversationId") ?? "",
    );
    if (conversation === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: ConversationDetailResponse = { ok: true, conversation };
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/conversations/:conversationId/messages?rootId&before|after|around&limit`: one window of the room or of a thread. */
conversationsApi.get(
  CONVERSATION_MESSAGES_PATH,
  whileFlagOn("rooms", async (c) => {
    const parsed = messageHistoryQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return invalidQuery(c, parsed.error);
    }
    const { user, membership } = c.get("principal");
    const history = await readMessageHistory(c.env.DB, {
      actorId: user.id,
      actorIsOwner: membership.role === "owner",
      conversationId: c.req.param("conversationId") ?? "",
      query: parsed.data,
      flags: readConversationFlags(c.env.HYBRID_MESSAGES),
      nowMs: Date.now(),
    });
    return history === null ? apiError(c, "NOT_FOUND") : c.json(history, 200);
  }),
);

async function commandOf(c: Context<WorkerEnv>): Promise<ConversationCommand> {
  return {
    actorId: c.get("principal").user.id,
    transport: "web",
    idempotencyKey: c.req.header("Idempotency-Key"),
    bodyText: await c.req.text(),
  };
}

function refusalResponse(c: Context<WorkerEnv>, refusal: ConversationRefusal): Response {
  switch (refusal.code) {
    case "VALIDATION_FAILED":
      return apiError(c, refusal.code, { fieldErrors: refusal.fieldErrors });
    case "IDEMPOTENCY_CONFLICT":
    case "TRANSITION_REJECTED":
      return apiError(c, refusal.code, { reason: refusal.reason });
    case "RATE_LIMITED": {
      const response = apiError(c, refusal.code);
      response.headers.set("Retry-After", String(refusal.retryAfterSeconds));
      return response;
    }
    default:
      return apiError(c, refusal.code);
  }
}

/** `POST /api/v1/conversations`: `201` for a new room and its replay, `200` for one that existed. */
conversationsApi.post(
  CONVERSATIONS_PATH,
  whileFlagOn("rooms", async (c) => {
    const outcome = await openRoom(c.env.DB, await commandOf(c));
    if (!outcome.ok) {
      return refusalResponse(c, outcome);
    }
    const body: OpenConversationResponse = outcome;
    return c.json(body, outcome.mutationId === null ? 200 : 201);
  }),
);

function roomCommand(run: (d1: D1Database, command: RoomCommand) => Promise<RoomCommandOutcome>): RoomHandler {
  return whileFlagOn("rooms", async (c) => {
    const outcome = await run(c.env.DB, {
      ...(await commandOf(c)),
      conversationId: c.req.param("conversationId") ?? "",
    });
    if (!outcome.ok) {
      return refusalResponse(c, outcome);
    }
    const body: ConversationCommandResponse = outcome;
    return c.json(body, 200);
  });
}

/** `PATCH /api/v1/conversations/:conversationId` with `{ name, expectedVersion }`; team channels only. */
conversationsApi.patch(CONVERSATION_PATH, roomCommand(renameRoom));

/** `POST /api/v1/conversations/:conversationId/archive` with `{ expectedVersion }`; team channels only. */
conversationsApi.post(CONVERSATION_ARCHIVE_PATH, roomCommand(archiveRoom));

/** `POST /api/v1/conversations/:conversationId/messages` with `{ text, rootId?, mentionUserIds? }`: `201`, also for a replay. */
conversationsApi.post(
  CONVERSATION_MESSAGES_PATH,
  whileFlagOn("rooms", async (c) => {
    const outcome = await sendMessage(c.env.DB, {
      ...(await commandOf(c)),
      conversationId: c.req.param("conversationId") ?? "",
    });
    if (!outcome.ok) {
      return refusalResponse(c, outcome);
    }
    const body: SendMessageResponse = outcome;
    return c.json(body, 201);
  }),
);

function personalState(
  flag: ConversationFlag,
  parameter: "conversationId" | "rootId" | "messageId",
  write: (
    d1: D1Database,
    request: PersonalStateRequest,
  ) => Promise<MessageProgressResponse | ThreadSubscriptionResponse | MessageSaveResponse | PersonalStateRefusal>,
): RoomHandler {
  return whileFlagOn(flag, async (c) => {
    const outcome = await write(c.env.DB, {
      actorId: c.get("principal").user.id,
      targetId: c.req.param(parameter) ?? "",
      bodyText: await c.req.text(),
    });
    return outcome.ok ? c.json(outcome, 200) : refusalResponse(c, outcome);
  });
}

/** `POST /api/v1/conversations/:conversationId/read` with `{ messageId }`, a message of this room. */
conversationsApi.post(CONVERSATION_READ_PATH, personalState("rooms", "conversationId", readRoomThrough));

/** `POST /api/v1/messages/:rootId/read` with `{ messageId }`, the root or a reply of this thread. */
conversationsApi.post(THREAD_READ_PATH, personalState("rooms", "rootId", readThreadThrough));

/** `POST /api/v1/messages/:rootId/subscription` with `{ choice, expectedVersion }`. */
conversationsApi.post(THREAD_SUBSCRIPTION_PATH, personalState("rooms", "rootId", chooseThreadSubscription));

/** `PUT /api/v1/messages/:messageId/save`: empty body or `{}`; idempotent. */
conversationsApi.put(MESSAGE_SAVE_PATH, personalState("saves", "messageId", saveMessage));

/** `DELETE /api/v1/messages/:messageId/save`: the same answer whether or not a save or message existed. */
conversationsApi.delete(MESSAGE_SAVE_PATH, personalState("saves", "messageId", removeMessageSave));

/** `GET /api/v1/messages/saved?cursor&limit`: the actor's saves in rooms they belong to now, latest first. */
conversationsApi.get(
  SAVED_MESSAGES_PATH,
  whileFlagOn("saves", async (c) => {
    // `readTextKeyedPage` reads these two; there is no other field.
    const others = { ...c.req.query() };
    delete others.limit;
    delete others.cursor;
    const parsed = z.strictObject({}).safeParse(others);
    if (!parsed.success) {
      return invalidQuery(c, parsed.error);
    }
    const actorId = c.get("principal").user.id;
    const page = await readTextKeyedPage(c, {
      actorId,
      resource: SAVED_MESSAGE_LIST_RESOURCE,
      filters: {},
      sort: SAVED_MESSAGE_LIST_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const { items, count } = await listSavedMessages(c.env.DB, actorId, { after: page.after, fetchLimit: page.page.fetchLimit });
    const body: SavedMessageListResponse = {
      ...(await page.page.toPage(items, ({ savedAt, messageId }) => ({ sortValue: savedAt, id: messageId }))),
      count,
    };
    return c.json(body, 200);
  }),
);
