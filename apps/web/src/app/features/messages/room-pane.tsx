import { epochMsToInstant } from "@dotteam/shared";
import {
  CONVERSATION_READ_ONLY_REASONS,
  RETAINED_HISTORY_DISCLOSURE,
  type ConversationDetail,
} from "@dotteam/shared/contracts/conversations";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronLeft, Eye, Lock, UsersRound } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  conversationQueryKeys,
  openRoomAnew,
  useMarkRoomRead,
  useRoom,
  useRoomList,
  type OpenRoomReading,
} from "../../api/conversations";
import { formatWibInstant } from "../../lib/format";
import { useShellMe } from "../shell/use-shell-me";
import { useDraft } from "./draft-store";
import { MessageComposer } from "./message-composer";
import { firstUnreadId } from "./message-history";
import { MessageStream } from "./message-stream";
import { STILL_LOADING_STATE } from "./messages-page";
import { unsentText, type DraftModel } from "./message-draft";
import { useConnection } from "./use-connection";

/** The heading of the open room; it takes focus when a room opens or its content is cleared. */
export const ROOM_HEADING_ID = "messages-room-heading";

/** Who can read the room. TASK-193 puts Rename and Archive beside it. */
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

/** Why there is no composer; `null` when the person can post. */
function noPostReason(room: ConversationDetail): string | null {
  if (room.kind === "team" && room.access === "oversight") {
    return `Only members of ${room.team.name} can post here. Your reading of this channel is recorded.`;
  }
  switch (room.readOnlyReason) {
    case CONVERSATION_READ_ONLY_REASONS.archived:
      return "This channel is archived. You can read it, but nobody can post in it.";
    case CONVERSATION_READ_ONLY_REASONS.projectClosed:
      return "This project is closed. You can read its discussion, but nobody can post in it.";
    case null:
      return room.allowedActions.post ? null : "You cannot post in this conversation.";
  }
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

/** Takes the place of the composer, with text the person had not sent yet. */
function NoPost({ reason, readAt, draft }: { reason: string; readAt: number | null; draft: DraftModel }) {
  const unsent = unsentText(draft);
  return (
    <div className="shrink-0 border-t border-border bg-surface px-4 py-3 text-sm md:px-6">
      <p data-slot="no-post" className="text-foreground">
        {reason}
      </p>
      {readAt === null ? null : (
        <p data-slot="read-at" className="text-text-secondary">
          You see the messages of {formatWibInstant(epochMsToInstant(readAt))}. To load newer ones, choose the channel in
          the list again.
        </p>
      )}
      {unsent === "" ? null : (
        <div data-slot="unsent-text" className="mt-2 flex flex-col gap-1">
          <p className="font-medium text-foreground">You did not send this text:</p>
          <p
            tabIndex={0}
            className="max-h-32 overflow-y-auto rounded-md border border-border bg-background px-3 py-2 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere] outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {unsent}
          </p>
        </div>
      )}
    </div>
  );
}

export function RoomPane({ conversationId }: { conversationId: string }) {
  const queryClient = useQueryClient();
  const me = useShellMe();
  const query = useRoom(conversationId);
  const rooms = useRoomList();
  const list = rooms.data;
  const listed = list?.state === "open" ? list.rooms.find(({ id }) => id === conversationId) : undefined;
  const { draft, change, submit, retry } = useDraft({ actorId: me.user.id, conversationId });
  const connection = useConnection(async () => {
    // Not `refetch`, which would read a room that may not be read by itself.
    await queryClient.invalidateQueries({ queryKey: conversationQueryKeys.room(conversationId) }, { cancelRefetch: false });
  });
  useEffect(() => change({ type: "opened", now: Date.now() }), [change]);

  const reading = query.data;
  const open = reading?.state === "open" ? reading : null;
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
  let state: "loading" | "error" | "denied" | "open";
  let body: ReactNode;
  // The list has the unread count, which decides where the room opens and what
  // counts as read. Only a list that failed with all its retries, or cannot be
  // asked, does not hold the room back: `errorUpdateCount` counts those alone.
  const countSettled = list !== undefined || rooms.errorUpdateCount > 0 || rooms.fetchStatus === "paused";
  // Messages held from an earlier visit may lack the ones that were counted.
  const holdsCounted = !listed?.unread?.messages || query.isFetchedAfterMount || query.fetchStatus === "paused";
  // Shown from an earlier visit because the read failed or cannot start: the
  // counted messages are not here, so the count cannot place the line or mark.
  const lacksCounted = !!listed?.unread?.messages && (!query.isFetchedAfterMount || query.isError);
  // Once on the screen the room stays there, whatever a later refresh does.
  const [shown, setShown] = useState(false);
  const shows = open !== null && (shown || (countSettled && holdsCounted));
  if (shows !== shown) setShown(shows);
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
          readerId={me.user.id}
          readerName={me.user.name}
          unread={lacksCounted ? null : (listed?.unread?.messages ?? null)}
          draft={draft}
          canPost={reason === null}
          updatedAt={query.dataUpdatedAt}
        />
        {reason === null ? (
          <MessageComposer
            roomName={open.room.name}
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
  } else if (open === null && query.isError) {
    state = "error";
    body = (
      <DataState
        state="error"
        title="This conversation could not be loaded."
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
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

  return (
    <section
      aria-labelledby={ROOM_HEADING_ID}
      data-room-state={state}
      data-room-access={room?.access}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div data-slot="room-header" className="flex shrink-0 flex-col gap-1 border-b border-border px-4 py-2 md:px-6">
        <div className="flex min-h-12 min-w-0 items-center gap-2">
          <Link
            to="/app/messages"
            aria-label="Back to all conversations"
            className="-ms-3 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring @3xl:hidden"
          >
            <ChevronLeft aria-hidden="true" className="size-5" />
          </Link>
          <div className="min-w-0 flex-1">
            <h1
              id={ROOM_HEADING_ID}
              tabIndex={-1}
              className="line-clamp-2 text-lg leading-6 font-semibold text-foreground outline-none [overflow-wrap:anywhere]"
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
          {room === undefined ? null : <RoomPeople room={room} />}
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
}

/** The messages, and how far the person has read them. */
function OpenRoom({
  reading,
  readerId,
  readerName,
  unread,
  draft,
  canPost,
  updatedAt,
}: {
  reading: OpenRoomReading;
  readerId: string;
  readerName: string;
  unread: number | null;
  draft: DraftModel;
  canPost: boolean;
  updatedAt: number;
}) {
  const { room, items } = reading;
  // Where the unread part began when the room was opened; it stays there while the room is open.
  const [unreadId] = useState(() => firstUnreadId(items, readerId, unread ?? 0));
  // Without a count the room opened at its end and may have passed over unread
  // messages, so this visit marks nothing; the next one opens at them.
  const [counted] = useState(unread !== null);
  const [atEnd, setAtEnd] = useState(false);
  const { mutate: markRead } = useMarkRoomRead(room.id);
  const reported = useRef<string | null>(null);
  const newestId = items.at(-1)?.id;

  // Only a member has a count, so a read under oversight moves nothing.
  // `updatedAt` asks again after a failure, with the next refresh.
  useEffect(() => {
    if (!counted || !atEnd || newestId === undefined || !unread || document.visibilityState !== "visible") return;
    if (reported.current === newestId) return;
    reported.current = newestId;
    markRead(newestId, { onError: () => (reported.current = null) });
  }, [counted, atEnd, newestId, unread, updatedAt, markRead]);

  return (
    <MessageStream
      reading={reading}
      readerId={readerId}
      readerName={readerName}
      unreadId={unreadId}
      outbox={draft.outbox}
      canPost={canPost}
      onAtEnd={setAtEnd}
    />
  );
}
