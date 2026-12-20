import { createFileRoute } from "@tanstack/react-router";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/tasks/$taskId`: UI-06 task detail (arrives with TASK-068). */
export const Route = createFileRoute("/app/tasks/$taskId")({
  component: ShellNotAvailableYet,
});
