import { epochMsToInstant } from "@dotteam/shared";
import type { ConversationListItem } from "@dotteam/shared/contracts/conversations";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bookmark, Plus } from "lucide-react";
import { useEffect, useId, useRef, type MouseEvent, type RefObject } from "react";
import { DataState } from "@/components/data-state/data-state";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { openRoomAnew } from "../../api/conversations";
import { formatWibInstant } from "../../lib/format";
import { STILL_LOADING_STATE } from "./messages-page";

/** New messages and replies of a room; `null` when the server has no count, which is never zero. */
function unreadOf(room: ConversationListItem): { text: string; label: string } | null {
  if (room.unread === null) return null;
  const { messages, replies } = room.unread;
  const total = messages + replies;
  if (total === 0) return null;
  const parts = [
    messages > 0 ? `${messages} new ${messages === 1 ? "message" : "messages"}` : "",
    replies > 0 ? `${replies} new ${replies === 1 ? "reply" : "replies"}` : "",
  ];
  const count = total > 99 ? "99+" : String(total);
  // Replies alone are named: opening the room shows nothing new, they wait in their thread.
  const text = messages > 0 ? `${count} new` : `${count} new ${total === 1 ? "reply" : "replies"}`;
  return { text, label: parts.filter((part) => part !== "").join(", ") };
}

/** The line under the name: the team, then what is special about the room. */
function scopeOf(room: ConversationListItem): string[] {
  const parts = room.kind === "team" ? [`Team: ${room.team.name}`] : [];
  if (room.readOnlyReason !== null) parts.push(room.kind === "team" ? "Archived" : "Project closed");
  if (room.access === "oversight") parts.push("Not a member");
  return parts;
}

function RoomRow({ room, current }: { room: ConversationListItem; current: boolean }) {
  const unread = unreadOf(room);
  const scope = scopeOf(room);
  const queryClient = useQueryClient();
  function open(event: MouseEvent) {
    // These open another tab or window, which reads the room itself.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    openRoomAnew(queryClient, room.id, room.access);
  }
  return (
    <li data-slot="room-row" data-room-id={room.id} data-access={room.access}>
      <Link
        to="/app/messages/$conversationId"
        params={{ conversationId: room.id }}
        aria-current={current ? "page" : undefined}
        onClick={open}
        className={cn(
          "relative flex min-h-11 flex-col gap-0.5 rounded-md px-3 py-2 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          current &&
            "bg-soft-indigo before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-full before:bg-brand hover:bg-soft-indigo",
        )}
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            data-slot="room-name"
            className={cn(
              "line-clamp-2 min-w-0 flex-1 text-foreground [overflow-wrap:anywhere]",
              unread === null ? "font-medium" : "font-semibold",
            )}
          >
            {room.name}
          </span>
          {unread === null ? null : (
            <span data-slot="room-unread" className="shrink-0 text-xs font-semibold text-brand tabular-nums">
              <span aria-hidden="true">{unread.text}</span>
              <span className="sr-only">{unread.label}</span>
            </span>
          )}
        </span>
        {scope.length === 0 ? null : (
          <span data-slot="room-scope" className="text-sm text-text-secondary [overflow-wrap:anywhere]">
            {scope.map((part, index) => (
              // What is special about the room stays on one line; a team name may break.
              <span key={part} className={part.startsWith("Team: ") ? undefined : "whitespace-nowrap"}>
                {part}
                {index === scope.length - 1 ? "" : " · "}
              </span>
            ))}
          </span>
        )}
        {room.preview === null ? null : (
          <span data-slot="room-preview" className="truncate text-sm text-text-secondary">
            {personName(room.preview.sender.name)}: {room.preview.excerpt}
          </span>
        )}
      </Link>
    </li>
  );
}

function RoomGroup({
  title,
  headingLevel,
  rooms,
  openRoomId,
}: {
  title: string;
  headingLevel: 2 | 3;
  rooms: readonly ConversationListItem[];
  openRoomId: string | null;
}) {
  const titleId = useId();
  if (rooms.length === 0) return null;
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-1">
      <Heading id={titleId} className="px-3 text-sm font-semibold text-text-secondary">
        {title}
      </Heading>
      <ul className="flex flex-col gap-0.5">
        {rooms.map((room) => (
          <RoomRow key={room.id} room={room} current={room.id === openRoomId} />
        ))}
      </ul>
    </section>
  );
}

/** Brings the row of the open room into view when the room opens, or when the list shows again beside it. */
function useOpenRowInView(openRoomId: string | null, listed: boolean): RefObject<HTMLDivElement | null> {
  const regionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const region = regionRef.current!;
    if (openRoomId === null || !listed) return undefined;
    let visible = false;
    const observer = new ResizeObserver(() => {
      const before = visible;
      visible = region.clientHeight > 0;
      if (visible && !before) region.querySelector("[aria-current=page]")?.scrollIntoView({ block: "nearest" });
    });
    observer.observe(region);
    return () => observer.disconnect();
  }, [openRoomId, listed]);
  return regionRef;
}

export interface RoomListProps {
  headingId: string;
  /** 1 while the list is the page, 2 beside an open room. */
  headingLevel: 1 | 2;
  reading: { rooms: ConversationListItem[] } | undefined;
  failed: boolean;
  fetching: boolean;
  /** Time of the last good read, in epoch milliseconds. */
  updatedAt: number;
  onRetry: () => void;
  openRoomId: string | null;
  /** Leaves the rooms with something new, and the open one. */
  onlyUnread: boolean;
  onOnlyUnread: (onlyUnread: boolean) => void;
  /** The way to the saved messages; `null` while saving is off. */
  saved: { current: boolean } | null;
  newChannelRef: RefObject<HTMLButtonElement | null>;
  /** Absent for a person who may not create a channel in any team. */
  onNewChannel: (() => void) | undefined;
}

/** The rooms of the person, team channels before project discussions, each with the latest activity first. */
export function RoomList(props: RoomListProps) {
  const { reading, failed, onNewChannel, onlyUnread, onOnlyUnread } = props;
  const filterRef = useRef<HTMLButtonElement>(null);
  const shown =
    reading?.rooms.filter((room) => !onlyUnread || room.id === props.openRoomId || unreadOf(room) !== null) ?? [];
  const regionRef = useOpenRowInView(props.openRoomId, shown.some(({ id }) => id === props.openRoomId));
  const Heading = props.headingLevel === 1 ? "h1" : "h2";
  const groupLevel = props.headingLevel === 1 ? 2 : 3;
  let state: "loading" | "error" | "empty" | "ready";
  let body;
  if (reading === undefined) {
    state = failed ? "error" : "loading";
    body = failed ? (
      <DataState
        state="error"
        title="The conversations could not be loaded."
        onRetry={props.onRetry}
        retrying={props.fetching}
        className="px-3"
      />
    ) : (
      <DataState state="loading" label="Loading conversations…" rows={5} className={`px-3 ${STILL_LOADING_STATE}`} />
    );
  } else {
    state = reading.rooms.length === 0 ? "empty" : "ready";
    body = (
      <>
        {failed ? (
          <p role="status" data-slot="list-stale" className="px-3 text-sm text-warning-text">
            Could not refresh. This list is from {formatWibInstant(epochMsToInstant(props.updatedAt))}.
          </p>
        ) : null}
        {state === "empty" ? (
          <DataState
            state="empty"
            title="No conversations yet."
            description={
              onNewChannel === undefined
                ? "Ask your team lead for access to a channel."
                : "Create a channel so a team can talk in one place."
            }
            className="px-3"
          />
        ) : shown.length === 0 ? (
          <DataState
            state="empty"
            title="No unread conversations."
            description="The Unread filter hides the others."
            action={
              <Button
                type="button"
                variant="outline"
                className="h-11 md:h-9"
                onClick={() => {
                  // This button goes away with the filter.
                  filterRef.current?.focus();
                  onOnlyUnread(false);
                }}
              >
                Clear filters
              </Button>
            }
            className="px-3"
          />
        ) : (
          <>
            <RoomGroup
              title="Team channels"
              headingLevel={groupLevel}
              rooms={shown.filter(({ kind }) => kind === "team")}
              openRoomId={props.openRoomId}
            />
            <RoomGroup
              title="Project discussions"
              headingLevel={groupLevel}
              rooms={shown.filter(({ kind }) => kind === "project")}
              openRoomId={props.openRoomId}
            />
          </>
        )}
      </>
    );
  }
  const hasFilter = state === "ready" || onlyUnread;
  return (
    <nav aria-label="Conversations" data-room-list-state={state} className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-16 shrink-0 items-center justify-between gap-3 px-4 py-2 @3xl:border-b @3xl:border-border">
        <Heading
          id={props.headingId}
          tabIndex={-1}
          className="text-2xl leading-8 font-semibold text-foreground outline-none @3xl:text-lg"
        >
          Messages
        </Heading>
        {onNewChannel === undefined ? null : (
          <Button
            ref={props.newChannelRef}
            type="button"
            variant="outline"
            className="h-11 md:h-9"
            onClick={onNewChannel}
          >
            <Plus aria-hidden="true" />
            New channel
          </Button>
        )}
      </div>
      {hasFilter || props.saved !== null ? (
        <div className="flex shrink-0 gap-2 px-4 pt-1 @3xl:pt-3">
          {hasFilter ? (
            <Button
              ref={filterRef}
              type="button"
              variant="outline"
              aria-pressed={onlyUnread}
              className={cn("h-11 font-normal md:h-9", onlyUnread && "border-brand text-brand hover:text-brand-hover")}
              onClick={() => onOnlyUnread(!onlyUnread)}
            >
              Unread
            </Button>
          ) : null}
          {props.saved === null ? null : (
            <Button
              asChild
              variant="outline"
              className={cn("h-11 font-normal md:h-9", props.saved.current && "border-brand text-brand hover:text-brand-hover")}
            >
              <Link to="/app/messages/saved" data-slot="saved-link" aria-current={props.saved.current ? "page" : undefined}>
                <Bookmark aria-hidden="true" />
                Saved
              </Link>
            </Button>
          )}
        </div>
      ) : null}
      <div ref={regionRef} className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-1 py-3 md:px-2">{body}</div>
    </nav>
  );
}
