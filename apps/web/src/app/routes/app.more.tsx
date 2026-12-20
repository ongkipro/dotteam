import { createFileRoute } from "@tanstack/react-router";
import { MorePage } from "../features/shell/shell-pages";

export const Route = createFileRoute("/app/more")({
  component: MorePage,
});
