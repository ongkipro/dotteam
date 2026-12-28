import type { ConversationDetail, ThreadSubscription, ThreadSubscriptionChoice } from "@dotteam/shared/contracts/conversations";
import { epochMsToInstant } from "@dotteam/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, X } from "lucide-react";
import { useEffect, useLayoutEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import {
  conversationQueryKeys,
  openThreadAnew,
  useChooseThreadAlerts,
  useMarkThreadRead,
  useThread,
  type OpenThreadReading,
} from "../../api/conversations";
import { formatWibInstant } from "../../lib/format";
import { useShellTier } from "../shell/use-shell-tier";
import { useDraft } from "./draft-store";
import { LinkedMessageNotice, UntilLinked, useLinkedMessage } from "./linked-message";
import { THREAD_HEADING_ID, type MessagePlace } from "./message-actions";
import { MessageComposer } from "./message-composer";
import { unsentText, type DraftModel } from "./message-draft";
import { firstUnreadId } from "./message-history";
import { MessageRow, MessageStream } from "./message-stream";
import { STILL_LOADING_STATE } from "./messages-page";
import { NoPost, noPostReason, useStreamOutbox } from "./no-post";
import { useConnection } from "./use-connection";
import { useReadMark } from "./use-read-mark";

// One thread of the open room (`ui.message-thread`, TASK-190): its root once,
// the replies oldest first, and a composer that names what it answers. It
// stands beside the room, and over it where both do not fit. Under oversight
// there is no composer and no Follow (`HM-R5`).

/** What the person gets of new replies; a mention always reaches them. */
function alertsText(choice: ThreadSubscription["choice"]): string {
  switch (choice) {
    case "follow":
      return "You get an Inbox alert for each reply.";
    case "mute":
      return "Muted: no alerts for replies. Mentions still reach you.";
    case null:
      return "No alerts for replies. Follow this thread to get them.";
  }
}

/** Follow or Mute, whichever the thread is not. It is about alerts only and saves nothing. */
function ThreadAlerts({ conversationId, rootId, subscription }: { conversationId: string; rootId: string; subscription: ThreadSubscription }) {
  const choose = useChooseThreadAlerts(conversationId, rootId);
  const { choice, version } = subscription;
  const next: ThreadSubscriptionChoice = choice === "follow" ? "mute" : "follow";
  // The thread is read again before an error shows. The lost answer of a stored
  // choice, or the same choice from another window, leaves nothing to say.
  const failed = choose.isError && choose.variables.choice !== choice;
  const Icon = next === "mute" ? BellOff : Bell;
  return (
    <div data-slot="thread-alerts" data-choice={choice ?? "none"} className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1">
      <p role="status" className="min-w-0 flex-1 basis-44 text-sm text-text-secondary">
        {alertsText(choice)}
      </p>
      <Button
        type="button"
        variant="outline"
        className="h-11 md:h-9"
        aria-disabled={choose.isPending}
        onClick={() => {
          if (!choose.isPending) choose.mutate({ choice: next, expectedVersion: version });
        }}
      >
        <Icon aria-hidden="true" />
        {next === "mute" ? "Mute" : "Follow"}
        <span className="sr-only"> this thread</span>
      </Button>
      {failed ? (
        <p role="alert" className="basis-full text-sm text-danger-text">
          Your choice was not saved. Try again.
        </p>
      ) : null}
    </div>
  );
}

export function ThreadPane({
  room,
  rootId,
  at,
  place,
  readerId,
  readerName,
  unreadInRoom,
  countSettled,
  onClose,
  className,
}: {
  room: ConversationDetail;
  rootId: string;
  /** The linked message of the thread. */
  at: string | undefined;
  /** The place of the room; the thread adds its root. */
  place: MessagePlace;
  readerId: string;
  readerName: string;
  /** Unread replies in all followed threads of the room; `null` while there is no count. It only says whether to wait for the read. */
  unreadInRoom: number | null;
  /** Whether that count is known or known not to come. It decides where the thread opens. */
  countSettled: boolean;
  onClose: () => void;
  className: string;
}) {
  const queryClient = useQueryClient();
  const query = useThread(room.id, rootId);
  const { draft, change, submit, retry } = useDraft({ actorId: readerId, conversationId: room.id, rootId });
  const connection = useConnection(async () => {
    await queryClient.invalidateQueries({ queryKey: conversationQueryKeys.thread(room.id, rootId) }, { cancelRefetch: false });
  });
  // On a phone the room below it is not visible, so this is the heading of the page.
  const Heading = useShellTier() === "tabs" ? "h1" : "h2";
  useEffect(() => change({ type: "opened", now: Date.now() }), [change]);
  useEffect(() => {
    const heading = document.getElementById(THREAD_HEADING_ID)!;
    // A linked message in a thread that was held is there at once and has the focus already.
    if (!heading.closest("section")!.contains(document.activeElement)) heading.focus();
  }, []);

  const reading = query.data;
  const open = reading?.state === "open" ? reading : null;
  const newestSequence = open?.items.at(-1)?.sequence ?? 0;
  useLayoutEffect(() => change({ type: "synced", sequence: newestSequence }), [change, newestSequence, draft.outbox]);
  // The control with focus may be gone with the content.
  const isDenied = reading?.state === "denied";
  useEffect(() => {
    if (isDenied && document.activeElement === document.body) document.getElementById(THREAD_HEADING_ID)?.focus();
  }, [isDenied]);

  // What this visit shows: replies it read itself, or, because the read failed
  // or cannot start, ones from an earlier visit. Those may lack the replies that
  // were counted, so such a visit marks nothing, whatever a later refresh does.
  const [visit, setVisit] = useState<"pending" | "loaded" | "held">("pending");
  if (visit === "pending" && open !== null && (query.isFetchedAfterMount || query.fetchStatus === "paused")) {
    setVisit(query.isFetchedAfterMount && !query.isError ? "loaded" : "held");
  }
  // Held replies wait for the read while something is counted. Under oversight there is no count and no read by itself.
  // Once on the screen the thread stays there, whatever a later refresh does.
  const [shown, setShown] = useState(false);
  const shows =
    open !== null &&
    (shown || open.subscription === null || (countSettled && (visit !== "pending" || unreadInRoom === 0)));
  if (shows !== shown) setShown(shows);
  // The thread's own count belongs to the replies that came with it. Before the
  // read of this visit only a room without unread replies says something: none.
  let unreadReplies: number | null = null;
  if (room.access === "member" && !query.isError) {
    if (visit === "loaded") unreadReplies = open?.unreadReplies ?? null;
    else if (visit === "pending" && unreadInRoom === 0) unreadReplies = 0;
  }

  const reason = noPostReason(room);
  let state: "loading" | "error" | "denied" | "open";
  let body: ReactNode;
  if (open !== null && shows) {
    state = "open";
    const { root } = open;
    const whose = root.sender.id === readerId ? "your message" : `${personName(root.sender.name)}’s message`;
    body = (
      <>
        {query.isError ? (
          <p role="status" data-slot="thread-stale" className="shrink-0 px-4 pt-2 text-sm text-warning-text md:px-6">
            Could not refresh. You see the replies of {formatWibInstant(epochMsToInstant(query.dataUpdatedAt))}.
          </p>
        ) : null}
        <OpenThread
          reading={open}
          at={at}
          place={{ ...place, rootId }}
          readerId={readerId}
          readerName={readerName}
          draft={draft}
          unreadReplies={unreadReplies}
          updatedAt={query.dataUpdatedAt}
          refreshFailed={query.isError || query.fetchStatus === "paused"}
        />
        {reason === null ? (
          <MessageComposer
            label={`Reply to ${whose} in ${room.name}`}
            members={room.members}
            readerId={readerId}
            headingId={THREAD_HEADING_ID}
            draft={draft}
            connection={connection}
            onChange={change}
            onSubmit={submit}
            onRetry={retry}
          />
        ) : (
          <NoPost
            reason={reason}
            readAt={room.access === "oversight" ? query.dataUpdatedAt : null}
            readAgain="To load newer ones, close this thread and open it again."
            draft={draft}
          />
        )}
      </>
    );
  } else if (isDenied) {
    state = "denied";
    body = (
      <div className="flex flex-col gap-2 px-4 py-6 md:px-6">
        <p className="font-medium text-foreground">This thread is not available.</p>
        <p className="text-text-secondary">It may not exist, or you may not have access to it.</p>
        {unsentText(draft) === "" ? null : (
          <p className="text-text-secondary">Your unsent text is kept until you sign out or close this page.</p>
        )}
      </div>
    );
  } else if (query.isError || (open === null && query.fetchStatus === "paused")) {
    state = "error";
    body = (
      <DataState
        state="error"
        title="This thread could not be loaded."
        onRetry={() => openThreadAnew(queryClient, room.id, rootId)}
        retrying={query.isFetching}
        className="px-4 md:px-6"
      />
    );
  } else {
    state = "loading";
    body = <DataState state="loading" label="Loading thread…" rows={4} className={`px-4 md:px-6 ${STILL_LOADING_STATE}`} />;
  }

  function onKeyDown(event: KeyboardEvent) {
    // A menu above the thread takes its own Escape, an input method too.
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onClose();
  }

  return (
    <section
      aria-labelledby={THREAD_HEADING_ID}
      data-slot="thread-pane"
      data-thread-state={state}
      onKeyDown={onKeyDown}
      className={`flex min-h-0 min-w-0 flex-col bg-background ${className}`}
    >
      {/* As the room header on a short screen, rings inside included. Its title row then keeps only the height of Close, so the stream holds a whole reply and the focus ring of its actions. */}
      <div data-slot="thread-header" className="flex shrink-0 flex-col gap-1 border-b border-border px-4 py-2 md:px-6 [@media(height<30rem)]:gap-0 [@media(height<30rem)]:py-0 [@media(height<30rem)]:**:focus-visible:ring-inset">
        <div className="flex min-h-12 min-w-0 items-center gap-2 [@media(height<30rem)]:min-h-11">
          <div className="min-w-0 flex-1">
            <Heading
              id={THREAD_HEADING_ID}
              tabIndex={-1}
              className="text-lg leading-6 font-semibold text-foreground outline-none"
            >
              Thread
            </Heading>
            <p className="line-clamp-2 text-sm text-text-secondary [overflow-wrap:anywhere] [@media(height<30rem)]:line-clamp-1">{room.name}</p>
          </div>
          <Button type="button" variant="ghost" size="icon" className="-me-4 size-11 md:-me-3 md:size-9" aria-label="Close thread" onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        </div>
        {shows && open?.subscription ? (
          <ThreadAlerts conversationId={room.id} rootId={rootId} subscription={open.subscription} />
        ) : null}
      </div>
      {body}
    </section>
  );
}

function OpenThread({
  reading,
  at,
  place,
  readerId,
  readerName,
  draft,
  unreadReplies,
  updatedAt,
  refreshFailed,
}: {
  reading: OpenThreadReading;
  at: string | undefined;
  place: MessagePlace & { rootId: string };
  readerId: string;
  readerName: string;
  draft: DraftModel;
  /**
   * Unread replies of this thread, 0 while it is not followed. `null` when this
   * visit may not mark: nothing is counted for the reader, or the counted
   * replies may be missing.
   */
  unreadReplies: number | null;
  updatedAt: number;
  refreshFailed: boolean;
}) {
  const queryClient = useQueryClient();
  const { root } = reading;
  const { conversationId, rootId } = place;
  const isMember = reading.subscription !== null;
  const linked = useLinkedMessage(place, at, reading, isMember, {
    failed: refreshFailed || !isMember,
    again: () => {
      if (isMember) void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.thread(conversationId, rootId) });
      else openThreadAnew(queryClient, conversationId, rootId);
    },
  });
  // The thread opens there, without a line.
  const [openAtId] = useState(() => firstUnreadId(reading.items, readerId, unreadReplies ?? 0));
  const { mutate: markRead } = useMarkThreadRead(conversationId, rootId);
  const onView = useReadMark({
    reading,
    readerId,
    unread: unreadReplies,
    updatedAt,
    headingId: THREAD_HEADING_ID,
    covered: false,
    followed: reading.subscription?.choice === "follow",
    markRead,
  });
  const outbox = useStreamOutbox(draft, place.canPost);

  const count = root.replyCount ?? 0;
  const anchorId = linked.state === "ready" ? at : undefined;
  return (
    <>
      <LinkedMessageNotice linked={linked} />
      <UntilLinked linked={linked}>
        <MessageStream
          reading={reading}
          place={place}
          label={`Thread in ${place.roomName}`}
          listLabel="Replies"
          lead={
            <div className="flex flex-col gap-3">
              <MessageRow message={root} isReader={root.sender.id === readerId} first place={place} anchored={anchorId === root.id} />
              <p data-slot="thread-count" className="flex items-center gap-3 text-sm font-medium text-text-secondary">
                <span className="shrink-0">{count === 0 ? "No replies yet" : `${count} ${count === 1 ? "reply" : "replies"}`}</span>
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
              </p>
            </div>
          }
          readerId={readerId}
          readerName={readerName}
          unreadId={null}
          openAtId={openAtId}
          anchorId={anchorId}
          outbox={outbox}
          onView={onView}
        />
      </UntilLinked>
    </>
  );
}
