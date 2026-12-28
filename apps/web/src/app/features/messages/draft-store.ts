import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { conversationQueryKeys, denyRoom, reloadRoom, sendMessageRequest, type RoomReading } from "../../api/conversations";
import { handleSessionBoundaryError } from "../session/session-boundary";
import {
  draftReducer,
  EMPTY_DRAFT,
  hasUnsentText,
  nextAttempt,
  retryAttempt,
  sendBlock,
  sendFailure,
  type Attempt,
  type DraftEvent,
  type DraftModel,
} from "./message-draft";
import { mentionedIds } from "./message-mentions";

// Drafts of every room the person wrote in (`ui.messages`, TASK-114), one per
// person and destination, in memory only. They live in the query cache, so
// they outlast a change of page and are gone with everything else private at
// sign-out and at the end of a session. A send belongs to its draft, not to a
// component: its answer arrives in the right room wherever the person is.

const DRAFTS_KEY = ["message-drafts"] as const;

/** Where a draft goes: a room, or with `rootId` one thread of it. */
export interface DraftPlace {
  actorId: string;
  conversationId: string;
  rootId?: string;
}

function draftKey({ actorId, conversationId, rootId }: DraftPlace) {
  return [...DRAFTS_KEY, actorId, conversationId, rootId ?? null] as const;
}

/**
 * Who shows a draft, per client. The cache tells its observers a moment later,
 * and until then React would put the old text back into the field, so a change
 * is told here at once.
 */
const listenersOf = new WeakMap<QueryClient, Set<() => void>>();

function draftListeners(queryClient: QueryClient): Set<() => void> {
  const known = listenersOf.get(queryClient);
  if (known !== undefined) return known;
  const listeners = new Set<() => void>();
  listenersOf.set(queryClient, listeners);
  // A draft waits as long as the session lasts.
  queryClient.setQueryDefaults(DRAFTS_KEY, { gcTime: Infinity });
  // Closing the page over unsent text asks first.
  window.addEventListener("beforeunload", (event) => {
    const drafts = queryClient.getQueriesData<DraftModel>({ queryKey: DRAFTS_KEY });
    if (drafts.some(([, draft]) => draft !== undefined && hasUnsentText(draft))) event.preventDefault();
  });
  return listeners;
}

function dispatch(queryClient: QueryClient, place: DraftPlace, event: DraftEvent): DraftModel {
  const listeners = draftListeners(queryClient);
  const queryKey = draftKey(place);
  const model = queryClient.getQueryData<DraftModel>(queryKey) ?? EMPTY_DRAFT;
  const next = draftReducer(model, event);
  if (next !== model) {
    queryClient.setQueryData<DraftModel>(queryKey, next);
    for (const listener of listeners) listener();
  }
  return next;
}

async function send(queryClient: QueryClient, place: DraftPlace, attempt: Attempt): Promise<void> {
  const { conversationId, rootId } = place;
  dispatch(queryClient, place, { type: "sending", attempt });
  let event: DraftEvent;
  let denied: 403 | 404 | null = null;
  try {
    const mentionUserIds = attempt.mentions && mentionedIds(attempt.mentions);
    const { sequence } = await sendMessageRequest(conversationId, { text: attempt.text, rootId, mentionUserIds }, attempt.key);
    event = { type: "delivered", key: attempt.key, sequence };
  } catch (error) {
    handleSessionBoundaryError(queryClient, error, undefined);
    const failure = sendFailure(error, Date.now());
    if (failure.kind === "denied") denied = failure.status;
    // The held list of members is wrong. The text comes back only after a new
    // one, or the next send would be refused the same way.
    if (failure.kind === "mentions") await reloadRoom(queryClient, conversationId).catch(() => undefined);
    event = { type: "failed", key: attempt.key, failure };
  }
  // Signed out meanwhile: the draft is gone and stays gone.
  if (queryClient.getQueryData(draftKey(place)) === undefined) return;
  dispatch(queryClient, place, event);
  const room = queryClient.getQueryData<RoomReading>(conversationQueryKeys.room(conversationId));
  // Opened again under oversight meanwhile: that one cannot post is known there.
  if (denied === 403 && room?.state === "open" && room.room.access === "oversight") return;
  if (denied !== null) {
    denyRoom(queryClient, conversationId, denied === 404 ? "gone" : "changed");
    return;
  }
  // Also after a refusal: it can mean that the room was closed.
  void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.room(conversationId) });
  if (rootId !== undefined) void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.thread(conversationId, rootId) });
  void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.list() });
}

/** Who is in the room as last read; `undefined` when it is not open. */
function memberIdsOf(queryClient: QueryClient, conversationId: string): ReadonlySet<string> | undefined {
  const reading = queryClient.getQueryData<RoomReading>(conversationQueryKeys.room(conversationId));
  return reading?.state === "open" ? new Set(reading.room.members.map(({ id }) => id)) : undefined;
}

/** The draft of one destination with its commands. */
export function useDraft({ actorId, conversationId, rootId }: DraftPlace) {
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (listener: () => void) => {
      const listeners = draftListeners(queryClient);
      listeners.add(listener);
      // Also when the cache is cleared at the end of a session.
      const unsubscribe = queryClient.getQueryCache().subscribe(listener);
      return () => {
        listeners.delete(listener);
        unsubscribe();
      };
    },
    [queryClient],
  );
  const draft = useSyncExternalStore(
    subscribe,
    () => queryClient.getQueryData<DraftModel>(draftKey({ actorId, conversationId, rootId })) ?? EMPTY_DRAFT,
  );

  const change = useCallback(
    (event: DraftEvent) => void dispatch(queryClient, { actorId, conversationId, rootId }, event),
    [queryClient, actorId, conversationId, rootId],
  );

  /** Sends the field. Reads the stored model, so two quick calls send once. */
  function submit(): void {
    const place = { actorId, conversationId, rootId };
    const model = queryClient.getQueryData<DraftModel>(draftKey(place)) ?? EMPTY_DRAFT;
    if (sendBlock(model) !== null) return;
    const next = nextAttempt(model, undefined, memberIdsOf(queryClient, conversationId));
    if (next.ok) void send(queryClient, place, next.attempt);
    else change({ type: "invalid", message: next.message });
  }

  /** Sends the waiting message again. */
  function retry(): void {
    const place = { actorId, conversationId, rootId };
    const model = queryClient.getQueryData<DraftModel>(draftKey(place)) ?? EMPTY_DRAFT;
    const attempt = retryAttempt(model, undefined, memberIdsOf(queryClient, conversationId));
    if (attempt !== null) void send(queryClient, place, attempt);
  }

  return { draft, change, submit, retry };
}
