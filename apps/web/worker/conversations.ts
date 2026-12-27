import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  conversationListQuerySchema,
  messageHistoryQuerySchema,
  type ConversationDetailResponse,
  type ConversationFlag,
  type ConversationListResponse,
} from "@dotteam/shared/contracts/conversations";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { conversationCapabilities, readConversationFlags } from "../src/lib/conversations/conversation-flags";
import { readMessageHistory } from "../src/lib/conversations/message-read";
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
// `/conversations/...` and later `/messages/...`. None is in
// `PAT_SCOPE_ROUTES`: every token gets `403` at the gate, whatever the flags.
// Then each handler answers in the order of `HM-R2`: flag `404`, request
// `422`, room `404`. Room access has no check of its own here: the statements
// of `src/lib/conversations` decide it, so an absent and a hidden room, and
// one lost during the request, give the same answer.

export const conversationsApi = new Hono<WorkerEnv>();

export const CONVERSATION_CAPABILITIES_PATH = "/conversations/capabilities" as const;
export const CONVERSATIONS_PATH = "/conversations" as const;
export const CONVERSATION_PATH = "/conversations/:conversationId" as const;
export const CONVERSATION_MESSAGES_PATH = "/conversations/:conversationId/messages" as const;

type RoomHandler = (c: Context<WorkerEnv>) => Promise<Response>;

/** Runs `handler` only while `flag` is on; otherwise the route answers like an unknown one. */
function whileFlagOn(flag: ConversationFlag, handler: RoomHandler): RoomHandler {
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
      nowMs: Date.now(),
    });
    return history === null ? apiError(c, "NOT_FOUND") : c.json(history, 200);
  }),
);
