import { createFileRoute } from "@tanstack/react-router";
import { InvitePage } from "../features/auth-pages/invite-page";

export const Route = createFileRoute("/invite")({
  component: InvitePage,
});
