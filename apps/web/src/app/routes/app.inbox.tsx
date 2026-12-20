import { createFileRoute } from "@tanstack/react-router";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

export const Route = createFileRoute("/app/inbox")({
  component: ShellNotAvailableYet,
});
