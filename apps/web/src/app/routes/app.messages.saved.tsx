import { createFileRoute } from "@tanstack/react-router";
import { SavedPane } from "../features/messages/saved-pane";

/** `/app/messages/saved`: the person's private list; as a fixed path it wins over a room id. */
export const Route = createFileRoute("/app/messages/saved")({
  component: SavedPane,
});
