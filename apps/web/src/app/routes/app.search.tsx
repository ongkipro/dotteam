import { createFileRoute } from "@tanstack/react-router";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/search`: authorized global search (B03-L2-12); placeholder until TASK-090. */
export const Route = createFileRoute("/app/search")({
  component: ShellNotAvailableYet,
});
