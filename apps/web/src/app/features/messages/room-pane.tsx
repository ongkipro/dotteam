import { epochMsToInstant } from "@dotteam/shared";
import { RETAINED_HISTORY_DISCLOSURE, type ConversationDetail } from "@dotteam/shared/contracts/conversations";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { ChevronLeft, Eye, Lock, UsersRound } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  conversationQueryKeys,
  mayReadByItself,
  openRoomAnew,
  openThreadAnew,
  useConversationCapabilities,
  useMarkRoomRead,
  useRoom,
  useRoomList,
  type OpenRoomReading,
} from "../../api/conversations";
import { formatWibInstant } from "../../lib/format";
import { noteRecent } from "../shell/shortcut-store";
import { useShellMe } from "../shell/use-shell-me";
import { CreateTaskDialog, type TaskOrigin } from "./create-task-dialog";
import { useDraft } from "./draft-store";
import { LinkedMessageNotice, UntilLinked, useLinkedMessage } from "./linked-message";
import { THREAD_HEADING_ID, type MessagePlace } from "./message-actions";
import { MessageComposer } from "./message-composer";
import { firstUnreadId } from "./message-history";
import { MessageStream } from "./message-stream";
import { MessagesVisit, STILL_LOADING_STATE } from "./messages-page";
import { returnTargetOf, type RoomSearch } from "./messages-search";
import { NoPost, noPostReason, useStreamOutbox } from "./no-post";
import { RoomAdmin } from "./room-admin";
import { opensElsewhere, ReturnLink } from "./return-link";
import { ThreadPane } from "./thread-pane";
import { unsentText, type DraftModel } from "./message-draft";
import { useConnection } from "./use-connection";
import { useReadMark } from "./use-read-mark";

/** The heading of the open room; it takes focus when a room opens or its content is cleared. */
export const ROOM_HEADING_ID = "messages-room-heading";

/** Who can read the room. */
function RoomPeople({ room }: { room: ConversationDetail }) {
  const { members } = room;
  const label = `${members.length} ${members.length === 1 ? "person" : "people"}`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="h-11 md:h-9">
          <UsersRound aria-hidden="true" />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="People in this conversation" className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-foreground">
          {room.kind === "team" ? "Members of the team" : "People who see the project"}
        </p>
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto text-sm">
          {members.map((member) => (
            <li key={member.id} className="[overflow-wrap:anywhere]">
              {personName(member.name)}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function RoomScope({ room }: { room: ConversationDetail }) {
  if (room.kind === "team") return <>Team: {room.team.name}</>;
  return (
    <>
      Discussion of the project{" "}
      <Link
        to="/app/projects/$projectId"
        params={{ projectId: room.project.id }}
        className="rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {room.project.name}
      </Link>
    </>
  );
}

/** Says in the header, in words and with an icon, that nobody or not this person can post. */
function ReadOnlySign({ recorded }: { recorded: boolean }) {
  const Icon = recorded ? Eye : Lock;
  return (
    <span
      data-slot="read-only-sign"
      className={`inline-flex items-center gap-1 font-medium whitespace-nowrap ${recorded ? "text-warning-text" : "text-text-secondary"}`}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {recorded ? "Read only, recorded" : "Read only"}
    </span>
  );
}

/** After a thread closed, focus goes to its message in the room: its replies, else its actions. */
function focusRoot(rootId: string): void {
  const focused = document.activeElement;
  if (focused !== null && focused !== document.body && focused.checkVisibility({ visibilityProperty: true })) return;
  const row = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(rootId)}"]`);
  const target =
    row?.querySelector<HTMLElement>("[data-slot=message-replies]") ??
    row?.querySelector<HTMLElement>("[data-slot=message-actions]") ??
    document.querySelector<HTMLElement>("[data-slot=message-stream]") ??
    document.getElementById(ROOM_HEADING_ID);
  target?.focus();
}

/** After the task form closed, focus goes to the actions of its message, which may be gone with the access. */
function focusActionsOf({ messageId, rootId }: TaskOrigin): void {
  const pane = rootId === undefined ? "section[data-room-state]" : "[data-slot=thread-pane]";
  const target =
    document.querySelector<HTMLElement>(`${pane} [data-message-id="${CSS.escape(messageId)}"] [data-slot=message-actions]`) ??
    (rootId === undefined ? null : document.getElementById(THREAD_HEADING_ID)) ??
    document.getElementById(ROOM_HEADING_ID);
  target?.focus();
}

/** One room, with the thread that `search` names beside it. */
export function RoomPane({ conversationId, search }: { conversationId: string; search: RoomSearch }) {
  const { thread: rootId, from } = search;
  const openedTaskOf = useRouterState({ select: ({ location }) => location.state.openedTaskOf });
  // Noted when a task was opened from this place; it counts only when the person comes back here.
  const [backTo] = useState(openedTaskOf);
  const at = backTo !== undefined && backTo === openedTaskOf ? backTo : search.at;
  // The Inbox row to return to stays the same, whatever is opened in the room meanwhile.
  const [openedAt] = useState(search.at);
  const router = useRouter();
  const navigate = useNavigate();
  const threadFromRoom = useRouterState({ select: ({ location }) => location.state.threadFromRoom === true });
  const queryClient = useQueryClient();
  const me = useShellMe();
  const query = useRoom(conversationId);
  const rooms = useRoomList();
  const visitStart = useContext(MessagesVisit);
  const isListConfirmed = rooms.dataUpdatedAt >= visitStart;
  const list = isListConfirmed ? rooms.data : undefined;
  const listed = list?.state === "open" ? list.rooms.find(({ id }) => id === conversationId) : undefined;
  const { draft, change, submit, retry } = useDraft({ actorId: me.user.id, conversationId });
  const connection = useConnection(async () => {
    // Not `refetch`, which would read a room that may not be read by itself.
    await queryClient.invalidateQueries({ queryKey: conversationQueryKeys.room(conversationId) }, { cancelRefetch: false });
  });
  useEffect(() => change({ type: "opened", now: Date.now() }), [change]);

  const reading = query.data;
  const held = reading?.state === "open" ? reading : null;
  // A fresh list drops the held rooms it does not name, so it confirms the others as a read of the room does.
  const open = isListConfirmed || query.dataUpdatedAt >= visitStart ? held : null;
  const denied = reading?.state === "denied" ? reading : null;
  const newest = open?.items.at(-1);

  // Before the paint, so a sent message never shows twice. Also after a change
  // of the outbox: a retry can confirm a message that the room holds already.
  const newestSequence = newest?.sequence ?? 0;
  useLayoutEffect(() => change({ type: "synced", sequence: newestSequence }), [change, newestSequence, draft.outbox]);

  // The control with focus may be gone with the content.
  const isDenied = denied !== null;
  useEffect(() => {
    if (isDenied && document.activeElement === document.body) document.getElementById(ROOM_HEADING_ID)?.focus();
  }, [isDenied]);

  const room = open?.room;
  const { data: features } = useConversationCapabilities();
  const isMember = room?.access === "member";
  const linksTasks = features?.taskLinking === true;
  const savesOn = features?.saves === true;
  const [taskOrigin, setTaskOrigin] = useState<TaskOrigin | null>(null);
  const place: MessagePlace = {
    conversationId,
    roomName: room?.name ?? "",
    from,
    canPost: room !== undefined && noPostReason(room) === null,
    decisionProjectId: room?.kind === "project" && noPostReason(room) === null ? room.project.id : null,
    openThread: rootId,
    threadFromRoom,
    canSave: isMember && savesOn,
    createTask: isMember && linksTasks ? setTaskOrigin : null,
  };

  const shownThread = useRef(rootId);
  useEffect(() => {
    const closed = shownThread.current;
    shownThread.current = rootId;
    if (closed !== undefined && rootId === undefined) focusRoot(closed);
  }, [rootId]);

  function closeThread() {
    // Back keeps the history short; a thread opened by its link has no room before it.
    if (threadFromRoom && router.history.canGoBack()) router.history.back();
    else {
      void navigate({
        to: "/app/messages/$conversationId",
        params: { conversationId },
        search: { from },
        replace: true,
      });
    }
  }

  let state: "loading" | "error" | "denied" | "open";
  let body: ReactNode;
  // The list has the unread count, which decides where the room opens and what
  // counts as read. Only a list that failed with all its retries in this visit,
  // or cannot be asked, does not hold the room back: `errorUpdatedAt` is the time of those alone.
  const listFailed = rooms.errorUpdatedAt >= visitStart || rooms.fetchStatus === "paused";
  const countSettled = list !== undefined || listFailed;
  // What an earlier visit left waits for whichever read can confirm it. A room
  // under oversight is not read by itself, so there only the list can.
  const waitsForList = held !== null && !mayReadByItself(held);
  const roomFailed = query.errorUpdatedAt >= visitStart || query.fetchStatus === "paused";
  // Without anything held, a room that failed before is not read by itself, so its error stays until "Retry".
  const neverRead = query.isError || query.fetchStatus === "paused";
  const couldNotRead = held === null ? neverRead : waitsForList ? listFailed : roomFailed;
  // Messages held from an earlier visit may lack the ones that were counted.
  const holdsCounted = !listed?.unread?.messages || query.isFetchedAfterMount || query.fetchStatus === "paused";
  // Shown from an earlier visit because the read failed or cannot start: the
  // counted messages are not here, so the count cannot place the line or mark.
  const lacksCounted = !!listed?.unread?.messages && (!query.isFetchedAfterMount || query.isError);
  // Once on the screen the room stays there, whatever a later refresh does.
  const [shown, setShown] = useState(false);
  const shows = open !== null && (shown || (countSettled && holdsCounted));
  if (shows !== shown) setShown(shows);
  const actorId = me.user.id;
  const isNoted = useRef(false);
  useEffect(() => {
    // Once, for the person who opened it. A room read under oversight never becomes a recent item (TASK-120).
    if (!shows || !isMember || isNoted.current) return;
    isNoted.current = true;
    noteRecent(queryClient, actorId, { kind: "room", id: conversationId });
  }, [queryClient, actorId, conversationId, shows, isMember]);
  if (open !== null && shows) {
    state = "open";
    const reason = noPostReason(open.room);
    body = (
      <>
        {query.isError ? (
          <p role="status" data-slot="room-stale" className="shrink-0 px-4 pt-2 text-sm text-warning-text md:px-6">
            Could not refresh. You see the messages of {formatWibInstant(epochMsToInstant(query.dataUpdatedAt))}.
          </p>
        ) : null}
        <OpenRoom
          reading={open}
          place={place}
          at={rootId === undefined ? at : undefined}
          readerId={me.user.id}
          readerName={me.user.name}
          unread={lacksCounted ? null : (listed?.unread?.messages ?? null)}
          draft={draft}
          updatedAt={query.dataUpdatedAt}
          refreshFailed={query.isError || query.fetchStatus === "paused"}
        />
        {reason === null ? (
          <MessageComposer
            label={`Message ${open.room.name}`}
            members={open.room.members}
            readerId={me.user.id}
            headingId={ROOM_HEADING_ID}
            draft={draft}
            connection={connection}
            onChange={change}
            onSubmit={submit}
            onRetry={retry}
          />
        ) : (
          <NoPost
            reason={reason}
            readAt={open.room.access === "oversight" ? query.dataUpdatedAt : null}
            readAgain="To load newer ones, choose the channel in the list again."
            draft={draft}
          />
        )}
      </>
    );
  } else if (denied !== null) {
    state = "denied";
    body = (
      <div className="flex flex-col items-start gap-2 px-4 py-6 md:px-6">
        <p className="font-medium text-foreground">
          {denied.reason === "gone"
            ? "This conversation is not available."
            : "Your access to this conversation changed."}
        </p>
        <p className="max-w-prose text-text-secondary">
          {denied.reason === "gone"
            ? "It may not exist, or you may not have access to it."
            : "Open it again to see what you can still read. If you are not a member of the team, your reading is recorded."}
        </p>
        {unsentText(draft) === "" ? null : (
          <p className="max-w-prose text-text-secondary">
            Your unsent text is kept until you sign out or close this page. It comes back with your access.
          </p>
        )}
        {denied.reason === "changed" ? (
          <Button
            type="button"
            variant="outline"
            className="mt-2 h-11 md:h-9"
            onClick={() => {
              document.getElementById(ROOM_HEADING_ID)?.focus();
              openRoomAnew(queryClient, conversationId);
            }}
          >
            Open again
          </Button>
        ) : null}
      </div>
    );
  } else if (open === null && couldNotRead) {
    state = "error";
    body = (
      <DataState
        state="error"
        title="This conversation could not be loaded."
        onRetry={() => void (waitsForList ? rooms.refetch() : query.refetch())}
        retrying={waitsForList ? rooms.isFetching : query.isFetching}
        className="px-4 md:px-6"
      />
    );
  } else {
    state = "loading";
    body = (
      <DataState
        state="loading"
        label="Loading conversation…"
        rows={5}
        className={`px-4 md:px-6 ${STILL_LOADING_STATE}`}
      />
    );
  }

  const target = from === "saved" && !savesOn ? null : returnTargetOf(from, room);
  const threadShown = rootId !== undefined && room !== undefined;
  const roomSection = (
    <section
      aria-labelledby={ROOM_HEADING_ID}
      data-room-state={state}
      data-room-access={room?.access}
      // Below 768 px the thread lies over the room, which keeps its scroll position.
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col", threadShown && "@max-3xl:invisible")}
    >
      {/* On a short screen (200% zoom of a laptop) one line of name and no vertical padding leave the stream its room; the focus rings of its controls are then drawn inside their edge, so the page header never covers them. */}
      <div data-slot="room-header" className="flex shrink-0 flex-col gap-1 border-b border-border px-4 py-2 md:px-6 [@media(height<30rem)]:gap-0 [@media(height<30rem)]:py-0 [@media(height<30rem)]:**:focus-visible:ring-inset">
        <div className="flex min-h-12 min-w-0 items-center gap-2">
          <Link
            to="/app/messages"
            aria-label="Back to all conversations"
            className={cn(
              "-ms-3 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
              // Beside a thread the list shows only where three panes fit.
              rootId === undefined ? "@3xl:hidden" : "@6xl:hidden",
            )}
          >
            <ChevronLeft aria-hidden="true" className="size-5" />
          </Link>
          <div className="min-w-0 flex-1">
            <h1
              id={ROOM_HEADING_ID}
              tabIndex={-1}
              className="line-clamp-2 text-lg leading-6 font-semibold text-foreground outline-none [overflow-wrap:anywhere] [@media(height<30rem)]:line-clamp-1"
            >
              {/* The list's name while the room loads; nothing of a room that was denied. */}
              {room?.name ?? (isDenied ? undefined : listed?.name) ?? "Conversation"}
            </h1>
            {room === undefined ? null : (
              <div className="flex flex-wrap items-center gap-x-3 text-sm">
                <p data-slot="room-scope" className="text-text-secondary [overflow-wrap:anywhere]">
                  <RoomScope room={room} />
                </p>
                {noPostReason(room) === null ? null : <ReadOnlySign recorded={room.access === "oversight"} />}
              </div>
            )}
          </div>
          {room === undefined ? null : (
            <>
              <RoomAdmin room={room} />
              <RoomPeople room={room} />
            </>
          )}
        </div>
        {room?.kind === "team" ? (
          <p data-slot="retained-history" className="pb-1 text-sm text-text-secondary">
            {RETAINED_HISTORY_DISCLOSURE}
          </p>
        ) : null}
      </div>
      {body}
    </section>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {target === null ? null : <ReturnLink target={target} messageId={openedAt} />}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {roomSection}
        {threadShown ? (
          <ThreadPane
            key={rootId}
            room={room}
            rootId={rootId}
            at={at}
            place={place}
            readerId={me.user.id}
            readerName={me.user.name}
            unreadInRoom={listed?.unread?.replies ?? null}
            countSettled={countSettled}
            onClose={closeThread}
            className="absolute inset-0 @3xl:static @3xl:w-80 @3xl:shrink-0 @3xl:border-s @3xl:border-border @4xl:w-96"
          />
        ) : null}
      </div>
      {taskOrigin === null ? null : (
        <CreateTaskDialog
          conversationId={conversationId}
          origin={taskOrigin}
          // A closed project takes no task, so it is no choice.
          defaultProjectId={room?.kind === "project" && room.readOnlyReason === null ? room.project.id : null}
          available={isMember && linksTasks}
          returnFocus={() => focusActionsOf(taskOrigin)}
          onClose={() => setTaskOrigin(null)}
        />
      )}
    </div>
  );
}

/** The messages, and how far the person has read them. */
function OpenRoom({
  reading,
  place,
  at,
  readerId,
  readerName,
  unread,
  draft,
  updatedAt,
  refreshFailed,
}: {
  reading: OpenRoomReading;
  place: MessagePlace;
  /** The linked message; none while a thread is open, which has its own. */
  at: string | undefined;
  readerId: string;
  readerName: string;
  unread: number | null;
  draft: DraftModel;
  updatedAt: number;
  refreshFailed: boolean;
}) {
  const queryClient = useQueryClient();
  const { room, items } = reading;
  const isMember = room.access === "member";
  const linked = useLinkedMessage(place, at, reading, isMember, {
    failed: refreshFailed || !isMember,
    again: () => {
      if (isMember) void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.room(room.id) });
      else openRoomAnew(queryClient, room.id);
    },
  });
  // Where the unread part began when the room was opened; it stays there while the room is open.
  const [unreadId] = useState(() => firstUnreadId(items, readerId, unread ?? 0));
  // Only a member has a count, so a read under oversight moves nothing.
  const { mutate: markRead } = useMarkRoomRead(room.id);
  const onView = useReadMark({
    reading,
    readerId,
    unread,
    updatedAt,
    headingId: ROOM_HEADING_ID,
    // Below 768 px an open thread lies over the room.
    covered: place.openThread !== undefined,
    followed: true,
    markRead,
  });
  const outbox = useStreamOutbox(draft, place.canPost);

  return (
    <>
      <LinkedMessageNotice
        linked={linked}
        openAlone={
          <Link
            to="/app/messages/$conversationId"
            params={{ conversationId: room.id }}
            search={{ thread: at, from: place.from }}
            state={{ threadFromRoom: true }}
            onClick={(event) => {
              if (at !== undefined && !opensElsewhere(event)) openThreadAnew(queryClient, room.id, at);
            }}
            className="inline-flex min-h-11 items-center rounded-sm font-medium text-brand underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-6"
          >
            Show it with its replies
          </Link>
        }
      />
      <UntilLinked linked={linked}>
        <MessageStream
          reading={reading}
          place={place}
          label={`Messages in ${room.name}`}
          listLabel="Messages"
          emptyText={place.canPost ? "No messages yet. Write the first one." : "No messages yet."}
          readerId={readerId}
          readerName={readerName}
          unreadId={unreadId}
          anchorId={linked.state === "ready" ? at : undefined}
          outbox={outbox}
          onView={onView}
        />
      </UntilLinked>
    </>
  );
}
