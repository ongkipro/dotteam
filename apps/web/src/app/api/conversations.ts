import {
  conversationCapabilitiesResponseSchema,
  conversationCommandResponseSchema,
  conversationDetailResponseSchema,
  conversationListResponseSchema,
  MESSAGE_FRESHNESS_SECONDS,
  MESSAGE_PAGE_LIMIT_MAX,
  messageHistoryResponseSchema,
  messageProgressResponseSchema,
  messageSaveResponseSchema,
  openConversationResponseSchema,
  savedMessageListResponseSchema,
  sendMessageResponseSchema,
  taskAudienceResponseSchema,
  threadSubscriptionResponseSchema,
  type ConversationDetail,
  type ConversationListItem,
  type Message,
  type MessageHistoryQueryInput,
  type MessageTaskChip,
  type OpenConversationInput,
  type OpenConversationResponse,
  type SavedMessage,
  type SendMessageInput,
  type ThreadSubscription,
  type ThreadSubscriptionChoice,
} from "@dotteam/shared/contracts/conversations";
import { PAGE_LIMIT_MAX } from "@dotteam/shared/contracts/common";
import { projectListResponseSchema } from "@dotteam/shared/contracts/projects";
import { teamListResponseSchema } from "@dotteam/shared/contracts/teams";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { apiRequest, ApiError } from "./client";

// Typed TanStack Query hooks over the Messages API (`ui.messages`, TASK-114,
// `HM-R5`). A `403` or `404` is stored as a `denied` reading: it replaces the
// content in the cache in one step and ends the refresh. Nothing here is
// prefetched, because a read of messages under oversight is recorded.

const CONVERSATIONS_PATH = "/api/v1/conversations";
const CONVERSATIONS_KEY = ["conversations"] as const;

export const conversationQueryKeys = {
  all: CONVERSATIONS_KEY,
  capabilities: () => [...CONVERSATIONS_KEY, "capabilities"] as const,
  list: () => [...CONVERSATIONS_KEY, "list"] as const,
  room: (conversationId: string) => [...CONVERSATIONS_KEY, "room", conversationId] as const,
  /** Every thread held of a room. */
  threads: (conversationId: string) => [...CONVERSATIONS_KEY, "thread", conversationId] as const,
  thread: (conversationId: string, rootId: string) => [...CONVERSATIONS_KEY, "thread", conversationId, rootId] as const,
  anchor: (conversationId: string, rootId: string | undefined, messageId: string) =>
    [...CONVERSATIONS_KEY, "anchor", conversationId, rootId ?? null, messageId] as const,
  discussion: (projectId: string) => [...CONVERSATIONS_KEY, "discussion", projectId] as const,
  channelTeams: () => [...CONVERSATIONS_KEY, "channel-teams"] as const,
  saved: () => [...CONVERSATIONS_KEY, "saved"] as const,
  taskProjects: () => [...CONVERSATIONS_KEY, "task-projects"] as const,
  taskAudience: (messageId: string, projectId: string) => [...CONVERSATIONS_KEY, "task-audience", messageId, projectId] as const,
};

/** Foreground refresh, early enough that an answer arrives within the freshness limit. */
const REFRESH_MS = (MESSAGE_FRESHNESS_SECONDS - 5) * 1000;
const CAPABILITIES_STALE_MS = 60_000;

function roomPath(conversationId: string, suffix = ""): string {
  return `${CONVERSATIONS_PATH}/${encodeURIComponent(conversationId)}${suffix}`;
}

export function isDenial(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

/** Every page of a list the screen shows as a whole; an item that moved between two pages counts once. */
export async function readAllPages<Item extends { id: string }>(
  read: (query: string) => Promise<{ items: Item[]; nextCursor: string | null }>,
): Promise<Item[]> {
  const items = new Map<string, Item>();
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: String(PAGE_LIMIT_MAX) });
    if (cursor !== null) query.set("cursor", cursor);
    const page = await read(query.toString());
    for (const item of page.items) if (!items.has(item.id)) items.set(item.id, item);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return [...items.values()];
}

/** Which Messages features are on. A screen that uses one shows nothing of it until this says `true`. */
export function useConversationCapabilities() {
  return useQuery({
    queryKey: conversationQueryKeys.capabilities(),
    queryFn: ({ signal }) =>
      apiRequest(`${CONVERSATIONS_PATH}/capabilities`, { schema: conversationCapabilitiesResponseSchema, signal }),
    staleTime: CAPABILITIES_STALE_MS,
  });
}

export type RoomListReading = { state: "open"; rooms: ConversationListItem[] } | { state: "denied" };

const refreshUnlessDenied = <Data extends { state: string }>(query: { state: { data: Data | undefined } }) =>
  query.state.data?.state !== "denied";

/** Every room the reader has, latest activity first, refreshed while the page is visible. `enabled` is false while rooms are off. */
export function useRoomList(enabled = true) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: conversationQueryKeys.list(),
    enabled,
    queryFn: async ({ signal }): Promise<RoomListReading> => {
      const askedAt = Date.now();
      let reading: RoomListReading;
      try {
        const rooms = await readAllPages((query) =>
          apiRequest(`${CONVERSATIONS_PATH}?${query}`, { schema: conversationListResponseSchema, signal }),
        );
        reading = { state: "open", rooms };
      } catch (error) {
        if (!isDenial(error)) throw error;
        reading = { state: "denied" };
        // Rooms were turned off, so the ways into Messages go too.
        void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.capabilities() });
      }
      dropUnconfirmedRooms(queryClient, reading, askedAt);
      return reading;
    },
    refetchInterval: (query) => (refreshUnlessDenied(query) ? REFRESH_MS : false),
    refetchOnWindowFocus: refreshUnlessDenied,
    refetchOnReconnect: refreshUnlessDenied,
  });
}

/** Takes a room and its preview out of the list now, then asks for the list again. */
function dropFromList(queryClient: QueryClient, conversationId: string): void {
  dropThreads(queryClient, conversationId);
  const queryKey = conversationQueryKeys.list();
  queryClient.setQueryData<RoomListReading>(
    queryKey,
    (list) => (list?.state === "open" ? { ...list, rooms: list.rooms.filter(({ id }) => id !== conversationId) } : list),
    // The time stays: nothing confirmed the other rooms.
    { updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt },
  );
  void queryClient.invalidateQueries({ queryKey });
}

/**
 * Takes the text of every held thread of a room away, what was found out
 * about linked messages, and after a denial its saved messages. One on the screen says that it is `denied`, or is as
 * if it was never read, because its room is read anew.
 */
function dropThreads(queryClient: QueryClient, conversationId: string, shown: "denied" | "unread" = "denied"): void {
  queryClient.removeQueries({ queryKey: [...CONVERSATIONS_KEY, "anchor", conversationId], type: "inactive" });
  if (shown === "denied") keepSaved(queryClient, ({ conversation }) => conversation.id !== conversationId);
  const queryKey = conversationQueryKeys.threads(conversationId);
  void queryClient.cancelQueries({ queryKey });
  for (const query of queryClient.getQueryCache().findAll({ queryKey })) {
    if (query.getObserversCount() === 0) queryClient.removeQueries({ queryKey: query.queryKey, exact: true });
    else if (shown === "denied") queryClient.setQueryData<ThreadReading>(query.queryKey, { state: "denied" });
    // Not `resetQueries`, which reads at once: the thread waits for its room.
    else query.reset();
  }
}

/** Clears a room after a denial, wherever it came from. */
export function denyRoom(queryClient: QueryClient, conversationId: string, reason: "gone" | "changed"): void {
  clearRoom(queryClient, conversationId, reason);
  dropFromList(queryClient, conversationId);
}

function clearRoom(queryClient: QueryClient, conversationId: string, reason: "gone" | "changed"): void {
  const queryKey = conversationQueryKeys.room(conversationId);
  // A read under way would bring the content back.
  void queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData<RoomReading>(queryKey, { state: "denied", reason });
  dropThreads(queryClient, conversationId);
}

/**
 * Whether a room may be read again without the person asking: only while they
 * read it as a member. A read under oversight is recorded and a denied room is
 * closed, so both wait for `openRoomAnew`. This one rule is the `enabled` of
 * the room query and so covers the interval, focus, reconnect, a new mount and
 * every invalidation. `undefined` is a room that was just opened.
 */
export function mayReadByItself(reading: RoomReading | undefined): boolean {
  return reading === undefined || (reading.state === "open" && reading.room.access === "member");
}

/**
 * The person opens a room: from the list, or with "Open again". Forgets what
 * was held, so it is read once as it is now; a member's room only refreshes.
 */
export function openRoomAnew(queryClient: QueryClient, conversationId: string, access?: ConversationListItem["access"]): void {
  const queryKey = conversationQueryKeys.room(conversationId);
  const state = queryClient.getQueryState<RoomReading>(queryKey);
  // Never read, or read right now for the first time.
  if (state === undefined || (state.data === undefined && state.status !== "error")) return;
  if (state.data?.state === "open" && state.data.room.access === "member" && access === "member") return;
  // A thread was read with the access of that time.
  dropThreads(queryClient, conversationId, "unread");
  void queryClient.resetQueries({ queryKey });
}

/**
 * Drops the held rooms that a fresh list does not confirm: gone from it, or
 * there with another access. A denied list drops them all. The open one shows
 * its denial. `askedAt` is when the list was asked for; a room read later
 * knows better.
 */
export function dropUnconfirmedRooms(queryClient: QueryClient, list: RoomListReading, askedAt: number): void {
  const access = new Map(list.state === "open" ? list.rooms.map((room) => [room.id, room.access]) : []);
  for (const query of queryClient.getQueryCache().findAll({ queryKey: [...CONVERSATIONS_KEY, "room"] })) {
    const reading = query.state.data as RoomReading | undefined;
    if (reading?.state !== "open") continue;
    const listed = access.get(reading.room.id);
    if (listed === reading.room.access) continue;
    if (list.state === "open" && query.state.dataUpdatedAt >= askedAt) continue;
    if (query.getObserversCount() === 0) {
      queryClient.removeQueries({ queryKey: query.queryKey, exact: true });
      dropThreads(queryClient, reading.room.id);
    } else clearRoom(queryClient, reading.room.id, listed === undefined ? "gone" : "changed");
  }
  if (list.state === "denied") {
    // The saved messages go with the rooms, and nothing asks for them again.
    if (queryClient.getQueryData(conversationQueryKeys.saved()) !== undefined) denySaved(queryClient);
    return;
  }
  const savedAt = queryClient.getQueryState(conversationQueryKeys.saved())?.dataUpdatedAt ?? 0;
  if (savedAt < askedAt) {
    keepSaved(queryClient, ({ conversation }) => access.get(conversation.id) === "member");
  }
}

/**
 * A room as last read. Its messages are one run without a gap, oldest first,
 * from the oldest one the person loaded to the newest. `denied` holds nothing
 * of it: `gone` for a `404`, `changed` when the reader's access is another one now.
 */
export type RoomReading =
  | { state: "open"; room: ConversationDetail; items: readonly Message[]; olderCursor: string | null }
  | { state: "denied"; reason: "gone" | "changed" };

export type OpenRoomReading = Extract<RoomReading, { state: "open" }>;

/** The held messages of a room or thread: one run without a gap up to the newest. */
interface MessageRun {
  items: readonly Message[];
  olderCursor: string | null;
}

/**
 * A thread as last read: its root once, its replies as one run, and how many of
 * them were unread then, `null` under oversight. `denied` holds nothing of it
 * and says only that it is not available.
 */
export type ThreadReading =
  | ({ state: "open"; root: Message; subscription: ThreadSubscription | null; unreadReplies: number | null } & MessageRun)
  | { state: "denied" };

export type OpenThreadReading = Extract<ThreadReading, { state: "open" }>;

/** Earlier messages put before `reading`, unless it changed at its start since they were asked for. */
export function withEarlier<Reading extends ({ state: "open" } & MessageRun) | { state: "denied" }>(
  reading: Reading | undefined,
  askedBefore: string,
  page: MessageRun,
): Reading | undefined {
  if (reading?.state !== "open" || reading.olderCursor !== askedBefore) return reading;
  return { ...reading, items: [...page.items, ...reading.items], olderCursor: page.olderCursor };
}

/** A refresh, with the earlier messages that were loaded while it ran. Runs that do not overlap are never joined over the gap. */
export function withLoadedMeanwhile<Open extends { state: "open" } & MessageRun>(
  fresh: Open,
  current: Open | { state: "denied"; reason?: string } | undefined,
): Open {
  const start = fresh.items[0]?.sequence;
  if (start === undefined || current?.state !== "open" || !current.items.some(({ sequence }) => sequence === start)) return fresh;
  const earlier = current.items.filter(({ sequence }) => sequence < start);
  return earlier.length === 0
    ? fresh
    : { ...fresh, items: [...earlier, ...fresh.items], olderCursor: current.olderCursor };
}

/** A refresh of a thread, with the choice of alerts that was stored while it ran. */
export function withNewerChoice(fresh: OpenThreadReading, current: ThreadReading | undefined): OpenThreadReading {
  const held = current?.state === "open" ? current.subscription : null;
  return held !== null && fresh.subscription !== null && held.version > fresh.subscription.version
    ? { ...fresh, subscription: held }
    : fresh;
}

/** A refresh, with the room as a command left it while the refresh ran. */
function withNewerRoom(fresh: OpenRoomReading, current: RoomReading | undefined): OpenRoomReading {
  return current?.state === "open" && current.room.version > fresh.room.version ? { ...fresh, room: current.room } : fresh;
}

function readHistory(conversationId: string, query: MessageHistoryQueryInput, signal?: AbortSignal) {
  const search = new URLSearchParams(Object.entries(query).filter((entry) => entry[1] !== undefined));
  return apiRequest(roomPath(conversationId, `/messages?${search.toString()}`), {
    schema: messageHistoryResponseSchema,
    signal,
  });
}

/**
 * The newest messages of a room, or replies of the thread `rootId`; with
 * `downTo` everything from the newest to that message, so no gap and no old
 * reply count stays.
 */
async function readNewest(conversationId: string, downTo: number | undefined, signal: AbortSignal, rootId?: string) {
  const limit = String(MESSAGE_PAGE_LIMIT_MAX);
  const newest = await readHistory(conversationId, downTo === undefined ? { rootId } : { rootId, limit }, signal);
  let { items, olderCursor } = newest;
  while (downTo !== undefined && olderCursor !== null && items[0] !== undefined && items[0].sequence > downTo) {
    const page = await readHistory(conversationId, { rootId, before: olderCursor, limit }, signal);
    items = [...page.items, ...items];
    olderCursor = page.olderCursor;
  }
  return { items, olderCursor, thread: newest.thread };
}

/**
 * One room with its messages, for a room the person opened. The refresh asks
 * for the room first: when the reader is no member any more, but could go on
 * under oversight, it stops before it reads a message, because only the person
 * may start a recorded read.
 */
export function useRoom(conversationId: string) {
  const queryClient = useQueryClient();
  const queryKey = conversationQueryKeys.room(conversationId);
  return useQuery({
    queryKey,
    queryFn: async ({ signal }): Promise<RoomReading> => {
      const held = queryClient.getQueryData<RoomReading>(queryKey);
      const readRoom = async () =>
        (await apiRequest(roomPath(conversationId), { schema: conversationDetailResponseSchema, signal })).conversation;
      try {
        if (held?.state !== "open") {
          const [room, { items, olderCursor }] = await Promise.all([readRoom(), readNewest(conversationId, undefined, signal)]);
          return { state: "open", room, items, olderCursor };
        }
        const room = await readRoom();
        if (held.room.access === "member" && room.access === "oversight") {
          dropFromList(queryClient, conversationId);
          return { state: "denied", reason: "changed" };
        }
        const { items, olderCursor } = await readNewest(conversationId, held.items[0]?.sequence, signal);
        const fresh: OpenRoomReading = { state: "open", room, items, olderCursor };
        const current = queryClient.getQueryData<RoomReading>(queryKey);
        return withNewerRoom(withLoadedMeanwhile<OpenRoomReading>(fresh, current), current);
      } catch (error) {
        if (!isDenial(error)) throw error;
        dropFromList(queryClient, conversationId);
        return { state: "denied", reason: error.status === 404 ? "gone" : "changed" };
      }
    },
    // A first read that failed waits for "Try again": nobody knows yet whether it is recorded.
    enabled: ({ state }) => mayReadByItself(state.data) && !(state.data === undefined && state.status === "error"),
    refetchInterval: REFRESH_MS,
  });
}

/**
 * The way to every read of messages in a room that is open already: a thread,
 * a linked message, earlier messages. It asks first whether the person is
 * still a member of a room they hold as a member. The access may have become
 * oversight, whose reads are recorded, and such a read only the person starts.
 * A room held under oversight needs no question, they opened it that way.
 * `null` without a read when the room is not open to them as before; it is
 * cleared then. Only the refresh of the room does not come here, it asks for
 * the room itself.
 */
async function readAsBefore<Result>(
  queryClient: QueryClient,
  conversationId: string,
  read: () => Promise<Result>,
  signal?: AbortSignal,
): Promise<Result | null> {
  const held = queryClient.getQueryData<RoomReading>(conversationQueryKeys.room(conversationId));
  if (held?.state !== "open") return null;
  if (held.room.access === "member") {
    try {
      const { conversation } = await apiRequest(roomPath(conversationId), { schema: conversationDetailResponseSchema, signal });
      if (conversation.access !== "member") {
        denyRoom(queryClient, conversationId, "changed");
        return null;
      }
    } catch (error) {
      if (!isDenial(error)) throw error;
      denyRoom(queryClient, conversationId, error.status === 404 ? "gone" : "changed");
      return null;
    }
  }
  return read();
}

/**
 * One thread of an open room. It refreshes by the rule of its room,
 * `mayReadByItself`: never under oversight and never after a denial.
 */
export function useThread(conversationId: string, rootId: string) {
  const queryClient = useQueryClient();
  const queryKey = conversationQueryKeys.thread(conversationId, rootId);
  return useQuery({
    queryKey,
    queryFn: async ({ signal }): Promise<ThreadReading> => {
      const held = queryClient.getQueryData<ThreadReading>(queryKey);
      const downTo = held?.state === "open" ? held.items[0]?.sequence : undefined;
      try {
        const newest = await readAsBefore(queryClient, conversationId, () => readNewest(conversationId, downTo, signal, rootId), signal);
        if (newest === null || newest.thread === null) return { state: "denied" };
        const { items, olderCursor, thread } = newest;
        const fresh: OpenThreadReading = { state: "open", ...thread, items, olderCursor };
        const current = queryClient.getQueryData<ThreadReading>(queryKey);
        return withNewerChoice(withLoadedMeanwhile<OpenThreadReading>(fresh, current), current);
      } catch (error) {
        if (!isDenial(error)) throw error;
        // No such thread in this room, or no such room any more: the room's own refresh tells which.
        void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.room(conversationId) });
        return { state: "denied" };
      }
    },
    enabled: ({ state }) =>
      state.data === undefined
        ? state.status !== "error"
        : state.data.state === "open" &&
          mayReadByItself(queryClient.getQueryData<RoomReading>(conversationQueryKeys.room(conversationId))),
    refetchInterval: REFRESH_MS,
  });
}

/** The person opens a thread: one that does not refresh by itself, or is not available, is read once as it is now. */
export function openThreadAnew(queryClient: QueryClient, conversationId: string, rootId: string): void {
  const queryKey = conversationQueryKeys.thread(conversationId, rootId);
  const held = queryClient.getQueryData<ThreadReading>(queryKey);
  const room = queryClient.getQueryData<RoomReading>(conversationQueryKeys.room(conversationId));
  if (held?.state === "open" && mayReadByItself(room)) return;
  void queryClient.resetQueries({ queryKey });
}

/** Where a linked message stands; never its text. */
export type AnchorReading = { state: "found"; sequence: number } | { state: "unavailable" };

/**
 * Looks a linked message up in the top level of a room, or in the thread
 * `rootId`. A message of another room or thread is as unavailable as one that
 * never was. Only for an open room, and asked once: no message ever moves.
 */
export function useAnchor(conversationId: string, rootId: string | undefined, messageId: string | undefined) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: conversationQueryKeys.anchor(conversationId, rootId, messageId ?? ""),
    queryFn: async ({ signal }): Promise<AnchorReading> => {
      if (messageId === undefined) return { state: "unavailable" };
      try {
        const around = () => readHistory(conversationId, { rootId, around: messageId, limit: "1" }, signal);
        const found = (await readAsBefore(queryClient, conversationId, around, signal))?.items.find(({ id }) => id === messageId);
        return found === undefined ? { state: "unavailable" } : { state: "found", sequence: found.sequence };
      } catch (error) {
        if (!isDenial(error)) throw error;
        return { state: "unavailable" };
      }
    },
    // Once: under oversight each question is a recorded read. After a failure the person asks again.
    enabled: ({ state }) => messageId !== undefined && state.data === undefined && state.status !== "error",
    staleTime: Infinity,
  });
}

/**
 * Loads the messages before the ones an open room, or its thread `rootId`,
 * holds. With `waits` a load without a network goes on once it is back, for a
 * linked message, which nobody pressed a button for.
 */
export function useEarlierMessages(conversationId: string, rootId?: string, { waits = false }: { waits?: boolean } = {}) {
  const queryClient = useQueryClient();
  const queryKey =
    rootId === undefined ? conversationQueryKeys.room(conversationId) : conversationQueryKeys.thread(conversationId, rootId);
  return useMutation<void, Error, string>({
    ...(waits && { networkMode: "online" }),
    mutationFn: async (before) => {
      try {
        const page = await readAsBefore(queryClient, conversationId, () => readHistory(conversationId, { rootId, before }));
        if (page === null) return;
        // The time of the last refresh stays: this read says nothing about newer messages.
        const updatedAt = queryClient.getQueryState(queryKey)?.dataUpdatedAt;
        queryClient.setQueryData<RoomReading | ThreadReading>(queryKey, (current) => withEarlier(current, before, page), { updatedAt });
      } catch (error) {
        if (!isDenial(error)) throw error;
        denyRoom(queryClient, conversationId, error.status === 404 ? "gone" : "changed");
      }
    },
  });
}

/** Sends one message or its retry; the answer holds ids only. */
export function sendMessageRequest(conversationId: string, input: SendMessageInput, idempotencyKey: string) {
  return apiRequest(roomPath(conversationId, "/messages"), {
    method: "POST",
    json: input,
    headers: { "Idempotency-Key": idempotencyKey },
    schema: sendMessageResponseSchema,
  });
}

/** Tells the server how far the person has read this room; the room list then counts again. */
export function useMarkRoomRead(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // Waits for the network: what was read stays read after the person left the room.
    networkMode: "online",
    mutationFn: (messageId: string) =>
      apiRequest(roomPath(conversationId, "/read"), {
        method: "POST",
        json: { messageId },
        schema: messageProgressResponseSchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: conversationQueryKeys.list() }),
    onError: (error) => {
      if (isDenial(error)) denyRoom(queryClient, conversationId, error.status === 404 ? "gone" : "changed");
    },
  });
}

/**
 * Tells the server how far the person has read a thread, so its replies leave
 * the count of the room. Only a member has such a position: a refusal means
 * that they are none any more.
 */
export function useMarkThreadRead(conversationId: string, rootId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // Waits for the network: as for a room.
    networkMode: "online",
    mutationFn: (messageId: string) =>
      apiRequest(`/api/v1/messages/${encodeURIComponent(rootId)}/read`, {
        method: "POST",
        json: { messageId },
        schema: messageProgressResponseSchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: conversationQueryKeys.list() }),
    onError: (error) => {
      if (isDenial(error)) denyRoom(queryClient, conversationId, "changed");
    },
  });
}

/** Puts a later state of an open room beside its messages, without reading any. */
function showRoom(queryClient: QueryClient, room: ConversationDetail): void {
  const queryKey = conversationQueryKeys.room(room.id);
  const state = queryClient.getQueryState<RoomReading>(queryKey);
  if (state?.data?.state !== "open" || state.data.room.version > room.version) return;
  if (state.data.room.access !== room.access) denyRoom(queryClient, room.id, "changed");
  // The time stays that of the messages.
  else queryClient.setQueryData<RoomReading>(queryKey, { ...state.data, room }, { updatedAt: state.dataUpdatedAt });
}

/**
 * The room as it is now, `null` when it is not open to the person any more.
 * It reads no message, so it may run by itself under oversight too.
 */
export async function reloadRoom(queryClient: QueryClient, conversationId: string): Promise<ConversationDetail | null> {
  try {
    const { conversation } = await apiRequest(roomPath(conversationId), { schema: conversationDetailResponseSchema });
    showRoom(queryClient, conversation);
    void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.list() });
    return conversation;
  } catch (error) {
    if (!isDenial(error)) throw error;
    denyRoom(queryClient, conversationId, error.status === 404 ? "gone" : "changed");
    return null;
  }
}

/** A new name for a channel, or its archive when there is none, against the version the person saw. */
export interface RoomChange {
  name?: string;
  expectedVersion: number;
}

/** Renames or archives a team channel. */
export function useChangeRoom(conversationId: string) {
  const queryClient = useQueryClient();
  return useMutation<ConversationDetail, Error, { change: RoomChange; idempotencyKey: string }>({
    mutationFn: async ({ change, idempotencyKey }) =>
      (
        await apiRequest(roomPath(conversationId, change.name === undefined ? "/archive" : ""), {
          method: change.name === undefined ? "POST" : "PATCH",
          json: change,
          headers: { "Idempotency-Key": idempotencyKey },
          schema: conversationCommandResponseSchema,
        })
      ).conversation,
    onSuccess: (room) => {
      showRoom(queryClient, room);
      void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.list() });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 404) denyRoom(queryClient, conversationId, "gone");
      // A lost answer may follow a stored change. The dialog says what happened, so a failure here adds nothing.
      else if (!(error instanceof ApiError) || error.status === 0 || error.status >= 500) {
        reloadRoom(queryClient, conversationId).catch(() => undefined);
      }
    },
  });
}

/** Follows or mutes a thread, against the version of the choice on the screen. */
export function useChooseThreadAlerts(conversationId: string, rootId: string) {
  const queryClient = useQueryClient();
  const queryKey = conversationQueryKeys.thread(conversationId, rootId);
  return useMutation<ThreadSubscription, Error, { choice: ThreadSubscriptionChoice; expectedVersion: number }>({
    mutationFn: async (input) =>
      (
        await apiRequest(`/api/v1/messages/${encodeURIComponent(rootId)}/subscription`, {
          method: "POST",
          json: input,
          schema: threadSubscriptionResponseSchema,
        })
      ).subscription,
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onSuccess: (subscription) => {
      queryClient.setQueryData<ThreadReading>(queryKey, (current) =>
        current?.state === "open" ? { ...current, subscription } : current,
      );
      // Replies count for the room only while the thread is followed.
      void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.list() });
    },
    onError: (error) => {
      if (isDenial(error)) denyRoom(queryClient, conversationId, "changed");
      // Also after a lost answer: the choice may be stored, with the next version. Awaited, so the message fits what shows.
      else return queryClient.invalidateQueries({ queryKey });
    },
  });
}

/** The discussion of a project the person sees; `null` before someone starts it. Only its id: the preview stays out of the cache. */
export function useProjectDiscussion(projectId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: conversationQueryKeys.discussion(projectId),
    enabled,
    queryFn: async ({ signal }): Promise<string | null> => {
      const query = new URLSearchParams({ projectId });
      try {
        const { items } = await apiRequest(`${CONVERSATIONS_PATH}?${query}`, { schema: conversationListResponseSchema, signal });
        return items[0]?.id ?? null;
      } catch (error) {
        // As for the room list: rooms were turned off.
        if (isDenial(error)) void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.capabilities() });
        throw error;
      }
    },
  });
}

export interface ChannelTeam {
  id: string;
  name: string;
  memberCount: number;
  isMember: boolean;
}

/** Teams by name, for the choice of a new channel. `enabled` is false for a role that may create none. */
export function useChannelTeams(enabled: boolean) {
  return useQuery({
    queryKey: conversationQueryKeys.channelTeams(),
    enabled,
    queryFn: ({ signal }): Promise<ChannelTeam[]> =>
      readAllPages((query) => apiRequest(`/api/v1/teams?${query}`, { schema: teamListResponseSchema, signal })),
  });
}

/** Opens the channel of this team and name; `mutationId` is `null` when it existed. */
export function useOpenConversation() {
  const queryClient = useQueryClient();
  return useMutation<OpenConversationResponse, Error, { input: OpenConversationInput; idempotencyKey: string }>({
    mutationFn: ({ input, idempotencyKey }) =>
      apiRequest(CONVERSATIONS_PATH, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: openConversationResponseSchema,
      }),
    // Awaited, so the list holds the new room before the dialog closes.
    onSuccess: ({ conversation }) => {
      if (conversation.kind === "project") {
        queryClient.setQueryData(conversationQueryKeys.discussion(conversation.project.id), conversation.id);
      }
      // It may be held as denied from before. Never under oversight: that would start a recorded read.
      if (conversation.access === "member") openRoomAnew(queryClient, conversation.id, "member");
      return queryClient.invalidateQueries({ queryKey: conversationQueryKeys.list() });
    },
  });
}

// ---------------------------------------------------------------------------
// Saves and tasks from messages (TASK-116)
// ---------------------------------------------------------------------------

/** Changes one held message in its room and in its thread; the times of their last refresh stay. */
function changeMessage(queryClient: QueryClient, conversationId: string, messageId: string, change: (message: Message) => Message): void {
  const changed = (message: Message) => (message.id === messageId ? change(message) : message);
  const roomKey = conversationQueryKeys.room(conversationId);
  queryClient.setQueryData<RoomReading>(
    roomKey,
    (reading) => (reading?.state === "open" ? { ...reading, items: reading.items.map(changed) } : reading),
    { updatedAt: queryClient.getQueryState(roomKey)?.dataUpdatedAt },
  );
  for (const { queryKey, state } of queryClient.getQueryCache().findAll({ queryKey: conversationQueryKeys.threads(conversationId) })) {
    queryClient.setQueryData<ThreadReading>(
      queryKey,
      (reading) =>
        reading?.state === "open" ? { ...reading, root: changed(reading.root), items: reading.items.map(changed) } : reading,
      { updatedAt: state.dataUpdatedAt },
    );
  }
  // A refresh that was asked before the change would undo it, so it starts again.
  refreshMessages(queryClient, conversationId);
}

/** Reads an open room and its threads again, each by its own rule. */
export function refreshMessages(queryClient: QueryClient, conversationId: string): void {
  void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.room(conversationId) });
  void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.threads(conversationId) });
}

/**
 * After a `404` for a message by its id: the person is no member of its room
 * any more, or the feature was turned off. The room itself tells which; when
 * it cannot be asked, its content goes.
 */
export async function recheckRoom(queryClient: QueryClient, conversationId: string): Promise<void> {
  void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.capabilities() });
  try {
    await reloadRoom(queryClient, conversationId);
  } catch {
    denyRoom(queryClient, conversationId, "changed");
  }
}

/** One page of the saved messages; `denied` when the feature was turned off meanwhile. */
export interface SavedPage {
  items: readonly SavedMessage[];
  count: number;
  nextCursor: string | null;
  denied: boolean;
}

/** Replaces every held page with one that says so, whichever page was refused. */
function denySaved(queryClient: QueryClient): void {
  const queryKey = conversationQueryKeys.saved();
  // A read under way, also the one that was refused, would keep the other pages.
  void queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData<InfiniteData<SavedPage>>(queryKey, {
    pages: [{ items: [], count: 0, nextCursor: null, denied: true }],
    pageParams: [null],
  });
}

/** Leaves only the saved messages that `keep` names, and corrects their number. */
function keepSaved(queryClient: QueryClient, keep: (item: SavedMessage) => boolean): void {
  const queryKey = conversationQueryKeys.saved();
  const held = queryClient.getQueryData<InfiniteData<SavedPage>>(queryKey);
  const dropped = held?.pages.flatMap(({ items }) => items).filter((item) => !keep(item)).length ?? 0;
  if (held === undefined || dropped === 0) return;
  queryClient.setQueryData<InfiniteData<SavedPage>>(queryKey, {
    ...held,
    pages: held.pages.map((page) => ({ ...page, items: page.items.filter(keep), count: Math.max(0, page.count - dropped) })),
  });
  // Also starts a refresh again that would bring them back.
  void queryClient.invalidateQueries({ queryKey });
}

/**
 * The person's saved messages in rooms they belong to now, latest save first.
 * A refused page clears them all and ends the refresh.
 * Nothing is held once the list is closed, so a visit never starts with an
 * excerpt whose access may have ended.
 */
export function useSavedMessages() {
  const queryClient = useQueryClient();
  return useInfiniteQuery({
    queryKey: conversationQueryKeys.saved(),
    queryFn: async ({ pageParam, signal }): Promise<SavedPage> => {
      const cursor = pageParam === null ? "" : `?${new URLSearchParams({ cursor: pageParam })}`;
      try {
        const { items, count, nextCursor } = await apiRequest(`/api/v1/messages/saved${cursor}`, {
          schema: savedMessageListResponseSchema,
          signal,
        });
        return { items, count, nextCursor, denied: false };
      } catch (error) {
        if (!isDenial(error)) throw error;
        denySaved(queryClient);
        void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.capabilities() });
        throw error;
      }
    },
    initialPageParam: null as string | null,
    getNextPageParam: ({ nextCursor }) => nextCursor,
    enabled: ({ state }) => !state.data?.pages.some(({ denied }) => denied),
    refetchInterval: REFRESH_MS,
    gcTime: 0,
  });
}

export interface SaveChange {
  conversationId: string;
  messageId: string;
  /** The state asked for, so a repeat never toggles. */
  saved: boolean;
}

/** Saves a message for the person alone, or removes that pointer. The message itself never changes. */
export function useSaveMessage() {
  const queryClient = useQueryClient();
  return useMutation<unknown, Error, SaveChange>({
    mutationFn: ({ messageId, saved }) =>
      apiRequest(`/api/v1/messages/${encodeURIComponent(messageId)}/save`, {
        method: saved ? "PUT" : "DELETE",
        schema: messageSaveResponseSchema,
      }),
    onSuccess: (_answer, { conversationId, messageId, saved }) => {
      changeMessage(queryClient, conversationId, messageId, (message) => ({ ...message, saved }));
      if (!saved) keepSaved(queryClient, (item) => item.messageId !== messageId);
      void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.saved() });
    },
    onError: async (error, { conversationId, saved }) => {
      // Removing is never refused for a message, so a refusal is about the feature.
      if (isDenial(error) && !saved) await queryClient.invalidateQueries({ queryKey: conversationQueryKeys.capabilities() });
      else if (isDenial(error)) await recheckRoom(queryClient, conversationId);
      else {
        // The answer may be lost after the change: what the server holds shows.
        refreshMessages(queryClient, conversationId);
        void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.saved() });
      }
    },
  });
}

/** A message on the screen, as last read, for a member of its room; `null` once its text is gone. */
export function useHeldMessage(conversationId: string, rootId: string | undefined, messageId: string): Message | null {
  const queryClient = useQueryClient();
  const subscribe = useCallback((listener: () => void) => queryClient.getQueryCache().subscribe(listener), [queryClient]);
  return useSyncExternalStore(subscribe, () => {
    const room = queryClient.getQueryData<RoomReading>(conversationQueryKeys.room(conversationId));
    if (room?.state !== "open" || room.room.access !== "member") return null;
    if (rootId === undefined) return room.items.find(({ id }) => id === messageId) ?? null;
    const thread = queryClient.getQueryData<ThreadReading>(conversationQueryKeys.thread(conversationId, rootId));
    if (thread?.state !== "open") return null;
    return thread.root.id === messageId ? thread.root : (thread.items.find(({ id }) => id === messageId) ?? null);
  });
}

export interface TaskProject {
  id: string;
  name: string;
  teams: readonly string[];
}

/** The projects that take a new task, by name. */
export function useTaskProjects() {
  return useQuery({
    queryKey: conversationQueryKeys.taskProjects(),
    queryFn: async ({ signal }): Promise<TaskProject[]> => {
      const projects = await readAllPages((query) =>
        apiRequest(`/api/v1/projects?${query}`, { schema: projectListResponseSchema, signal }),
      );
      return projects
        .filter(({ lifecycle, archivedAt }) => archivedAt === null && lifecycle !== "completed" && lifecycle !== "canceled")
        .map(({ id, name, teams }) => ({ id, name, teams: teams.map((team) => team.name) }))
        .sort((a, b) => a.name.localeCompare(b.name, "en"));
    },
    gcTime: 0,
  });
}

/**
 * Who would see a task made from this message in `projectId`, as counts, with
 * the revision that a confirmation names. Every choice of a project asks again.
 */
export function useTaskAudience(conversationId: string, messageId: string, projectId: string) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: conversationQueryKeys.taskAudience(messageId, projectId),
    enabled: projectId !== "",
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({ sourceMessageId: messageId });
      try {
        return await apiRequest(`/api/v1/projects/${encodeURIComponent(projectId)}/task-audience?${query}`, {
          schema: taskAudienceResponseSchema,
          signal,
        });
      } catch (error) {
        // The project or the message, the answer does not say which.
        if (isDenial(error)) {
          void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.taskProjects() });
          void recheckRoom(queryClient, conversationId);
        }
        throw error;
      }
    },
    gcTime: 0,
  });
}

/** Asks for an audience from the start: the one on the screen is not true any more. */
export function forgetTaskAudience(queryClient: QueryClient, messageId: string, projectId: string): void {
  void queryClient.resetQueries({ queryKey: conversationQueryKeys.taskAudience(messageId, projectId) });
}

/** Puts a new task beside its message before the next refresh does. */
export function showTaskOfMessage(queryClient: QueryClient, conversationId: string, messageId: string, task: MessageTaskChip): void {
  changeMessage(queryClient, conversationId, messageId, (message) =>
    message.tasks.some(({ id }) => id === task.id) ? message : { ...message, tasks: [...message.tasks, task] },
  );
}
