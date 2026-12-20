import { createFileRoute } from "@tanstack/react-router";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/updates`: posted updates across visible projects (arrives with TASK-069). */
export const Route = createFileRoute("/app/updates")({
  component: ShellNotAvailableYet,
});
