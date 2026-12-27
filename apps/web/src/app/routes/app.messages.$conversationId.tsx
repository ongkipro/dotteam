import { createFileRoute } from "@tanstack/react-router";
import { roomSearchOf } from "../features/messages/messages-search";
import { RoomPane } from "../features/messages/room-pane";

/**
 * `/app/messages/$conversationId`: one room; a hidden and an unknown one look
 * the same. `?thread=` opens a thread beside it, `at=` leads to one message and
 * `from=` names the screen to go back to (TASK-190).
 */
export const Route = createFileRoute("/app/messages/$conversationId")({
  validateSearch: roomSearchOf,
  component: RoomRoute,
});

function RoomRoute() {
  const { conversationId } = Route.useParams();
  // Again, because the router keeps what its validation dropped.
  const search = roomSearchOf(Route.useSearch());
  // Keyed by room: nothing of one room is on screen while another one loads.
  return <RoomPane key={conversationId} conversationId={conversationId} search={search} />;
}
