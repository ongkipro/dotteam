import { createFileRoute } from "@tanstack/react-router";
import { IntegrationsPage } from "../features/integrations/integrations-page";
import { SettingsNav } from "../features/settings-nav/settings-nav";
import { ShellNotFound } from "../features/shell/shell-pages";
import { useShellMe } from "../features/shell/use-shell-me";

export const Route = createFileRoute("/app/settings/integrations")({
  component: IntegrationsSettingsPage,
});

/**
 * `/app/settings/integrations` (TASK-130): owner sees Access tokens and GitHub
 * repositories; Director and CTO see scoped GitHub repositories only; Staff
 * gets the neutral not-found state with zero API requests.
 */
function IntegrationsSettingsPage() {
  const me = useShellMe();
  const role = me.membership.role;
  if (role !== "owner" && role !== "director" && role !== "cto") {
    return <ShellNotFound />;
  }
  return (
    <main data-route-id={Route.id} className="flex flex-col gap-6 bg-background px-4 pt-2 pb-6 md:px-6">
      <SettingsNav />
      <IntegrationsPage role={role} />
    </main>
  );
}
