import { createFileRoute } from "@tanstack/react-router";
import { NotAvailableYet } from "../not-available-yet";

export const Route = createFileRoute("/invite")({
  component: NotAvailableYet,
});
