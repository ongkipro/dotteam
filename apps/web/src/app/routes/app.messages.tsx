import { createFileRoute, Outlet, retainSearchParams, useMatch, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { MessagesPage } from "../features/messages/messages-page";
import { roomListSearchOf, roomSearchOf } from "../features/messages/messages-search";

/**
 * `/app/messages` and the open room below it (UI-11, TASK-114): the room list
 * stays mounted beside or behind the room, so going back returns to its row.
 * It has no loader: a link preload must never read a room, because a read
 * under oversight is recorded. The Unread filter stays in the URL while the
 * person moves between rooms (TASK-190).
 */
export const Route = createFileRoute("/app/messages")({
  validateSearch: roomListSearchOf,
  search: { middlewares: [retainSearchParams(["unread"])] },
  component: MessagesRoute,
});

function MessagesRoute() {
  const { conversationId } = useParams({ strict: false });
  const { thread } = roomSearchOf(useSearch({ strict: false }));
  const { unread } = roomListSearchOf(Route.useSearch());
  const savedOpen = useMatch({ from: "/app/messages/saved", shouldThrow: false }) !== undefined;
  // Not the one of this route: it would leave the open room.
  const navigate = useNavigate();
  return (
    <MessagesPage
      openRoomId={conversationId ?? null}
      savedOpen={savedOpen}
      threadOpen={conversationId !== undefined && thread !== undefined}
      onlyUnread={unread === true}
      onOnlyUnread={(next) =>
        void navigate({
          to: ".",
          search: (current) => ({ ...current, unread: next ? true : undefined }),
          state: true,
          replace: true,
        })
      }
    >
      <Outlet />
    </MessagesPage>
  );
}
