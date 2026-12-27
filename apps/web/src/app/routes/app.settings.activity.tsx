import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { parseActivitySearch, type ActivitySearchState } from "../features/activity-log/activity-logic";
import { ActivityAccessLost, ActivityLogPage } from "../features/activity-log/activity-log-page";
import { SettingsNav } from "../features/settings-nav/settings-nav";
import { ShellNotFound } from "../features/shell/shell-pages";
import { useShellMe } from "../features/shell/use-shell-me";

export const Route = createFileRoute("/app/settings/activity")({
  validateSearch: parseActivitySearch,
  component: ActivitySettingsRoute,
});

/**
 * `/app/settings/activity` (TASK-131): owner sees organization events;
 * Director and CTO see events of visible projects only; Staff gets the
 * neutral not-found state with zero API requests. Whoever had the right
 * and lost it during this visit reads that instead, until they leave.
 */
function ActivitySettingsRoute() {
  const me = useShellMe();
  const filters = Route.useSearch();
  const navigate = Route.useNavigate();
  const role = me.membership.role;

  const allowed = role === "owner" || role === "director" || role === "cto";
  /** The person who had the right during this visit; someone else signing in does not inherit it. */
  const [grantedTo, setGrantedTo] = useState<string | null>(null);
  if (allowed && grantedTo !== me.user.id) setGrantedTo(me.user.id);

  if (!allowed) {
    return grantedTo === me.user.id ? (
      <main data-route-id={Route.id} className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6">
        <ActivityAccessLost />
      </main>
    ) : (
      <ShellNotFound />
    );
  }

  function changeFilters(next: ActivitySearchState) {
    void navigate({ search: next, replace: true });
  }

  return (
    <main data-route-id={Route.id} className="flex flex-col gap-6 bg-background px-4 pt-2 pb-6 md:px-6">
      <SettingsNav />
      <ActivityLogPage
        // A new role starts clean: no open drawer keeps a record of the old one.
        key={`${me.user.id}:${role}`}
        userId={me.user.id}
        role={role}
        filters={filters}
        onFiltersChange={changeFilters}
      />
    </main>
  );
}
