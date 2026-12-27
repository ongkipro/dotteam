import { createFileRoute } from "@tanstack/react-router";
import { RoomPane } from "../features/messages/room-pane";

/** `/app/messages/$conversationId`: one room; a hidden and an unknown one look the same. */
export const Route = createFileRoute("/app/messages/$conversationId")({
  component: RoomRoute,
});

function RoomRoute() {
  const { conversationId } = Route.useParams();
  // Keyed by room: nothing of one room is on screen while another one loads.
  return <RoomPane key={conversationId} conversationId={conversationId} />;
}
