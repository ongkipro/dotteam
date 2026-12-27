import type { InboxTab } from "@dotteam/shared/contracts/inbox";
import { createFileRoute } from "@tanstack/react-router";
import { inboxTabOf, validateInboxSearch } from "../features/inbox/inbox-definitions";
import { InboxPage } from "../features/inbox/inbox-page";

/**
 * `/app/inbox`: the Inbox (TASK-070). The tab lives in the URL
 * (`?tab=updates`, else Action needed), so Back from an opened item returns
 * to the same tab; a tab change replaces the history entry. `filter=messages`
 * leaves the message items of Updates (TASK-190).
 */
export const Route = createFileRoute("/app/inbox")({
  validateSearch: validateInboxSearch,
  component: InboxRoute,
});

function InboxRoute() {
  // Again, because the router keeps what its validation dropped.
  const search = validateInboxSearch(Route.useSearch());
  const navigate = Route.useNavigate();
  function changeTab(next: InboxTab) {
    void navigate({ search: next === "updates" ? { tab: "updates" } : {}, replace: true });
  }
  return (
    <InboxPage
      tab={inboxTabOf(search)}
      filter={search.filter}
      onTabChange={changeTab}
      onFilterChange={(filter) => void navigate({ search: { tab: "updates", filter }, replace: true })}
    />
  );
}
