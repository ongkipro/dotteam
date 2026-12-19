import { createFileRoute } from "@tanstack/react-router";
import { NotAvailableYet } from "../not-available-yet";

export const Route = createFileRoute("/app/projects/$projectId")({
  component: NotAvailableYet,
});
