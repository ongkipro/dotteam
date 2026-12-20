import { createFileRoute } from "@tanstack/react-router";
import { MemberAdmin } from "../features/member-admin/member-admin";
import { SettingsNav } from "../features/settings-nav/settings-nav";
import { ShellNotFound } from "../features/shell/shell-pages";
import { useShellMe } from "../features/shell/use-shell-me";

export const Route = createFileRoute("/app/settings/members")({
  component: MembersSettingsPage,
});

/**
 * `/app/settings/members` (TASK-047): `owner` only. Any other role gets the
 * shell's neutral not-found state and the page asks the API for nothing.
 */
function MembersSettingsPage() {
  const me = useShellMe();
  if (me.membership.role !== "owner") {
    return <ShellNotFound />;
  }
  return (
    <main data-route-id={Route.id} className="flex flex-col gap-6 bg-background px-4 pt-2 pb-6 md:px-6">
      <SettingsNav />
      <MemberAdmin />
    </main>
  );
}
