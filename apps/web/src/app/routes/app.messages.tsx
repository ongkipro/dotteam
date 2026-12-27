import { createFileRoute, Outlet, useParams } from "@tanstack/react-router";
import { MessagesPage } from "../features/messages/messages-page";

/**
 * `/app/messages` and the open room below it (UI-11, TASK-114): the room list
 * stays mounted beside or behind the room, so going back returns to its row.
 * It has no loader: a link preload must never read a room, because a read
 * under oversight is recorded.
 */
export const Route = createFileRoute("/app/messages")({
  component: MessagesRoute,
});

function MessagesRoute() {
  const { conversationId } = useParams({ strict: false });
  return (
    <MessagesPage openRoomId={conversationId ?? null}>
      <Outlet />
    </MessagesPage>
  );
}
