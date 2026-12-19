import { createFileRoute } from "@tanstack/react-router";
import { NotAvailableYet } from "../not-available-yet";

export const Route = createFileRoute("/sign-in")({
  component: NotAvailableYet,
});
