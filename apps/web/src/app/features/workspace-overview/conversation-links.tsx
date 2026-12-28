import type { ConversationListItem } from "@dotteam/shared/contracts/conversations";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { openRoomAnew, useRoomList } from "../../api/conversations";
import { opensElsewhere } from "../messages/return-link";
import { useOwnRead, type AttentionRead } from "./attention-state";

// Links to rooms on Overview and Team Workspace (`ui.attention`, TASK-118):
// the name, what is special about the room and how much is new for the reader,
// never a message. A room under oversight has no count (`DEC-036`).

/**
 * The room list for an attention screen. One held from an earlier visit is
 * nothing here before the server confirmed it: a room may be out of reach by
 * now. `null` when rooms were turned off meanwhile.
 */
export function useAttentionRooms(): { rooms: ConversationListItem[]; read: AttentionRead; refetch: () => void } | null {
  const list = useRoomList();
  const read = useOwnRead(list);
  if (read.data?.state === "denied") return null;
  return {
    rooms: read.data?.rooms ?? [],
    read,
    refetch: () => void list.refetch(),
  };
}

/** `2 new messages · 1 new reply`; empty when nothing is new. */
export function newInRoomText({ messages, replies }: { messages: number; replies: number }): string {
  const parts = [];
  if (messages > 0) parts.push(`${messages} new ${messages === 1 ? "message" : "messages"}`);
  if (replies > 0) parts.push(`${replies} new ${replies === 1 ? "reply" : "replies"}`);
  return parts.join(" · ");
}

export function hasNew({ unread }: ConversationListItem): boolean {
  return unread !== null && unread.messages + unread.replies > 0;
}

function describe(room: ConversationListItem, withTeam: boolean): string {
  const parts = [];
  if (room.kind === "project") parts.push("Project discussion");
  else if (withTeam) parts.push(`Team: ${room.team.name}`);
  if (room.readOnlyReason !== null) parts.push(room.kind === "team" ? "Archived" : "Project closed");
  if (room.access === "oversight") parts.push("Not a member, reading is recorded");
  else if (room.unread === null) parts.push("New messages could not be counted");
  return parts.join(" · ");
}

export function ConversationLinks({
  rooms,
  labelledBy,
  withTeam,
}: {
  rooms: readonly ConversationListItem[];
  labelledBy?: string;
  /** Names the team of a channel; needless on the page of that team. */
  withTeam: boolean;
}) {
  const queryClient = useQueryClient();
  return (
    <ul aria-labelledby={labelledBy} className="divide-y divide-border rounded-lg border border-border bg-background">
      {rooms.map((room) => {
        const text = describe(room, withTeam);
        const news = room.unread === null ? "" : newInRoomText(room.unread);
        return (
          <li key={room.id} data-row-id={room.id} data-access={room.access}>
            <Link
              to="/app/messages/$conversationId"
              params={{ conversationId: room.id }}
              onClick={(event) => {
                // The room may be held from before, with another access.
                if (!opensElsewhere(event)) openRoomAnew(queryClient, room.id, room.access);
              }}
              className="flex min-h-13 flex-col justify-center gap-0.5 rounded-lg px-4 py-2.5 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:min-h-11"
            >
              <span
                data-slot="conversation-name"
                className="text-base font-medium break-words text-foreground [overflow-wrap:anywhere] md:text-sm"
              >
                {room.name}
              </span>
              {text === "" && news === "" ? null : (
                <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-sm text-text-secondary">
                  {text === "" ? null : <span className="[overflow-wrap:anywhere]">{text}</span>}
                  {news === "" ? null : (
                    <span data-slot="conversation-new" className="font-semibold text-brand tabular-nums">
                      {news}
                    </span>
                  )}
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
