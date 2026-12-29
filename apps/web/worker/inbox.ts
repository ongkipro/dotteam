import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  inboxListQuerySchema,
  type InboxListResponse,
  type InboxMarkAllReadResponse,
  type InboxMarkReadResponse,
  type InboxUnreadCountResponse,
  type MyWorkResponse,
} from "@dotteam/shared/contracts/inbox";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { createDb } from "../src/db/client";
import { readConversationFlags } from "../src/lib/conversations/conversation-flags";
import {
  INBOX_LIST_RESOURCE,
  INBOX_LIST_SORT,
  PROJECT_ITEMS_ONLY,
  countUnreadInboxItems,
  inboxItemPosition,
  listInboxItems,
  type InboxSources,
} from "../src/lib/inbox/inbox-read";
import {
  isInboxNotificationPathId,
  markAllInboxItemsRead,
  markInboxItemRead,
  parseInboxReadBody,
} from "../src/lib/inbox/inbox-read-state";
import { readMyWork } from "../src/lib/my-work/my-work-read";
import { loadActorScope } from "../src/lib/permissions/actor-scope";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { readTextKeyedPage, withActorScope } from "./teams";

// Inbox and My Work routes (`api.inbox`): TASK-065.
// Pre-mounted by TASK-057 so each API lane edits only this file:
// `worker/index.ts` mounts this sub-app at `/api/v1` after the session and
// active-member gate, so every route registered here is gated and its path
// is relative to `/api/v1` (for example `/inbox`). Register routes at
// module top level; `app.route` copies them when `worker/index.ts` loads. An
// unmatched path falls through to the TASK-035 `/api/*` 404 envelope.
// Reads re-load the actor scope and apply the TASK-050 predicate on every
// request and page, so an item, title or count never outlives access. Mark
// read is an unaudited recipient-scoped conditional update (`B02-L1-02`);
// another user's, a hidden and an absent id are the same 404. Message items
// (TASK-113) exist only for a web session while `rooms` is on, items of runs
// and requests (TASK-198, `KP-R5`) only for a web session.
export const inboxApi = new Hono<WorkerEnv>();

/** What this request may see beside the older kinds: nothing for a personal token, and no message item while `rooms` is off. */
function sourcesOf(c: Context<WorkerEnv>): InboxSources {
  if (c.get("principal").authKind !== "session") {
    return PROJECT_ITEMS_ONLY;
  }
  return { messages: readConversationFlags(c.env.HYBRID_MESSAGES).has("rooms"), process: true };
}

/** Relative to `/api/v1`. */
export const API_INBOX_PATH = "/inbox" as const;
export const API_INBOX_UNREAD_COUNT_PATH = "/inbox/unread-count" as const;
export const API_INBOX_READ_ALL_PATH = "/inbox/read-all" as const;
export const API_INBOX_ITEM_READ_PATH = "/inbox/:notificationId/read" as const;
export const API_MY_WORK_PATH = "/me/work" as const;

/** `GET /api/v1/inbox?tab=action|updates&filter=messages&cursor&limit`: newest first. */
inboxApi.get(
  API_INBOX_PATH,
  withActorScope(async (c, db, scope) => {
    const query = inboxListQuerySchema.safeParse({ tab: c.req.query("tab"), filter: c.req.query("filter") });
    if (!query.success) {
      return apiError(c, "VALIDATION_FAILED", {
        fieldErrors: z.flattenError(query.error).fieldErrors as FieldErrors,
      });
    }
    const { tab, filter } = query.data;
    const page = await readTextKeyedPage(c, {
      actorId: scope.userId,
      resource: INBOX_LIST_RESOURCE,
      // A cursor belongs to its filter too.
      filters: { tab, filter },
      sort: INBOX_LIST_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const items = await listInboxItems(
      db,
      scope,
      tab,
      { after: page.after, fetchLimit: page.page.fetchLimit },
      sourcesOf(c),
      filter,
    );
    const body: InboxListResponse = await page.page.toPage(items, inboxItemPosition);
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/inbox/unread-count`: the visible unread items of both tabs, together and each. */
inboxApi.get(
  API_INBOX_UNREAD_COUNT_PATH,
  withActorScope(async (c, db, scope) => {
    const body: InboxUnreadCountResponse = { ok: true, ...(await countUnreadInboxItems(db, scope, sourcesOf(c))) };
    return c.json(body, 200);
  }),
);

/** `POST /api/v1/inbox/read-all`: empty body or `{}`. */
inboxApi.post(API_INBOX_READ_ALL_PATH, async (c) => {
  const db = createDb(c.env.DB);
  const actorId = c.get("principal").user.id;
  if ((await loadActorScope(db, actorId)) === null) {
    return apiError(c, "FORBIDDEN");
  }
  const parsed = parseInboxReadBody(await c.req.text());
  if (!parsed.ok) {
    return apiError(c, "VALIDATION_FAILED", { fieldErrors: parsed.fieldErrors });
  }
  const body: InboxMarkAllReadResponse = {
    ok: true,
    markedCount: await markAllInboxItemsRead(db, actorId, sourcesOf(c)),
  };
  return c.json(body, 200);
});

/** `POST /api/v1/inbox/:notificationId/read`: empty body or `{}`; idempotent. */
inboxApi.post(API_INBOX_ITEM_READ_PATH, async (c) => {
  const db = createDb(c.env.DB);
  const actorId = c.get("principal").user.id;
  if ((await loadActorScope(db, actorId)) === null) {
    return apiError(c, "FORBIDDEN");
  }
  const notificationId = c.req.param("notificationId");
  if (!isInboxNotificationPathId(notificationId)) {
    return apiError(c, "NOT_FOUND");
  }
  const parsed = parseInboxReadBody(await c.req.text());
  if (!parsed.ok) {
    return apiError(c, "VALIDATION_FAILED", { fieldErrors: parsed.fieldErrors });
  }
  const marked = await markInboxItemRead(db, actorId, notificationId, sourcesOf(c));
  if (marked === null) {
    return apiError(c, "NOT_FOUND");
  }
  const body: InboxMarkReadResponse = { ok: true, id: marked.id, readAt: marked.readAt };
  return c.json(body, 200);
});

/** `GET /api/v1/me/work`: review queue and own open tasks, grouped against today in WIB. */
inboxApi.get(
  API_MY_WORK_PATH,
  withActorScope(async (c, db, scope) => {
    const work = await readMyWork(db, scope, Date.now());
    const body: MyWorkResponse = { ok: true, today: work.today, groups: work.groups, truncated: work.truncated };
    return c.json(body, 200);
  }),
);
