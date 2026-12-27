import { createFileRoute } from "@tanstack/react-router";
import { NoRoomOpen } from "../features/messages/messages-page";

/** `/app/messages`: the room list; a wide screen says beside it that no room is open. None opens by itself. */
export const Route = createFileRoute("/app/messages/")({
  component: NoRoomOpen,
});
