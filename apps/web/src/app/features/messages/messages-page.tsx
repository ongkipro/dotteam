import { useEffect, useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { cn } from "@/lib/utils";
import { useChannelTeams, useConversationCapabilities, useRoomList, type RoomListReading } from "../../api/conversations";
import { MOBILE_TAB_BAR_CLEARANCE } from "../shell/mobile-tab-bar";
import { ShellNotFound } from "../shell/shell-pages";
import { useShellMe } from "../shell/use-shell-me";
import { useShellTier } from "../shell/use-shell-tier";
import { NewChannelDialog } from "./new-channel-dialog";
import { RoomList } from "./room-list";
import { ROOM_HEADING_ID } from "./room-pane";

// Messages (`ui.messages`, TASK-114, UI-11): the room list and the open room.
// From 768 px of content width both show side by side, below it one at a time.
// The panes scroll, not the page, so the composer stays in reach. With `rooms`
// off the page is the shell's neutral not-found and asks for nothing else
// (`HM-R5`).

const LIST_HEADING_ID = "messages-list-heading";
const SHELL_HEADER_HEIGHT = "4rem";

/** Skeletons stay still (WCAG 2.2.2, the UI gate's `loop-pause`). */
export const STILL_LOADING_STATE = "[&_[data-slot=skeleton]]:animate-none";

export interface MessagesPageProps {
  openRoomId: string | null;
  /** A thread takes the place of the list where the three do not fit side by side. */
  threadOpen: boolean;
  onlyUnread: boolean;
  onOnlyUnread: (onlyUnread: boolean) => void;
  children: ReactNode;
}

export function MessagesPage(props: MessagesPageProps) {
  const capabilities = useConversationCapabilities();
  if (capabilities.isError || capabilities.data === undefined) {
    return (
      <main data-messages-state={capabilities.isError ? "error" : "loading"} className="bg-background px-4 md:px-6">
        {capabilities.isError ? (
          <DataState
            state="error"
            title="Messages could not be loaded."
            onRetry={() => void capabilities.refetch()}
            retrying={capabilities.isFetching}
          />
        ) : (
          <DataState state="loading" label="Loading Messages…" rows={4} className={STILL_LOADING_STATE} />
        )}
      </main>
    );
  }
  if (!capabilities.data.rooms) return <ShellNotFound />;
  return <Messages {...props} />;
}

function Messages({ openRoomId, threadOpen, onlyUnread, onOnlyUnread, children }: MessagesPageProps) {
  const list = useRoomList();
  const { role } = useShellMe().membership;
  // The server's rule: the owner for every team, a Director or CTO for their own. Staff ask for nothing.
  const teams = useChannelTeams(role !== "staff").data?.filter((team) => role === "owner" || team.isMember) ?? [];
  const [creating, setCreating] = useState(false);
  const newChannelRef = useRef<HTMLButtonElement>(null);
  const tier = useShellTier();
  useRoomFocus(openRoomId);

  // `404` for the list means that rooms were turned off while the page was open.
  if (list.data?.state === "denied") return <ShellNotFound />;

  const tabBar = tier === "tabs" ? ` - ${MOBILE_TAB_BAR_CLEARANCE}` : "";
  return (
    <main
      data-messages-state="ready"
      data-room-open={openRoomId !== null}
      style={{ height: `calc(100dvh - ${SHELL_HEADER_HEIGHT}${tabBar})` }}
      className="@container min-h-96 min-w-0 bg-background"
    >
      <div className="flex h-full min-w-0">
        <div
          className={cn(
            "min-h-0 w-full min-w-0 shrink-0 flex-col @3xl:w-80 @3xl:border-e @3xl:border-border",
            threadOpen ? "@6xl:flex" : "@3xl:flex",
            openRoomId === null ? "flex" : "hidden",
          )}
        >
          <RoomList
            headingId={LIST_HEADING_ID}
            headingLevel={openRoomId === null ? 1 : 2}
            reading={list.data as Extract<RoomListReading, { state: "open" }> | undefined}
            failed={list.isError}
            fetching={list.isFetching}
            updatedAt={list.dataUpdatedAt}
            onRetry={() => void list.refetch()}
            openRoomId={openRoomId}
            onlyUnread={onlyUnread}
            onOnlyUnread={onOnlyUnread}
            newChannelRef={newChannelRef}
            onNewChannel={teams.length > 0 ? () => setCreating(true) : undefined}
          />
        </div>
        <div className={cn("min-h-0 min-w-0 flex-1 flex-col @3xl:flex", openRoomId === null ? "hidden" : "flex")}>
          {children}
        </div>
      </div>
      {creating ? (
        <NewChannelDialog teams={teams} returnFocusRef={newChannelRef} onClose={() => setCreating(false)} />
      ) : null}
    </main>
  );
}

/**
 * Focus after a move between the list and a room, when the control that caused
 * it is gone: a room gets it on its heading, the list on the row of the room
 * that was open. The first page load leaves focus alone.
 */
function useRoomFocus(openRoomId: string | null): void {
  const previous = useRef(openRoomId);
  useEffect(() => {
    const left = previous.current;
    previous.current = openRoomId;
    if (left === openRoomId) return;
    if (openRoomId !== null) {
      const focused = document.activeElement;
      if (focused === null || focused === document.body || !focused.checkVisibility()) {
        document.getElementById(ROOM_HEADING_ID)?.focus();
      }
      return;
    }
    const row = [...document.querySelectorAll<HTMLElement>("[data-room-id] a")].find(
      (link) => link.closest<HTMLElement>("[data-room-id]")?.dataset.roomId === left,
    );
    (row ?? document.getElementById(LIST_HEADING_ID))?.focus();
  }, [openRoomId]);
}

export function NoRoomOpen() {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <p className="text-text-secondary">Choose a conversation to read it here.</p>
    </div>
  );
}
