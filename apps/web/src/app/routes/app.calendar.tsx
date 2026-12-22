import { createFileRoute } from "@tanstack/react-router";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/calendar`: the read-only WIB calendar (B03-L2-13); placeholder until TASK-088. */
export const Route = createFileRoute("/app/calendar")({
  component: ShellNotAvailableYet,
});
