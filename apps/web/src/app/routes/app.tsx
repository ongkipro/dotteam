import { createFileRoute, Outlet } from "@tanstack/react-router";

/** `/app` layout: the session boundary and shell arrive with later Batch 01 tasks. */
export const Route = createFileRoute("/app")({
  component: Outlet,
});
