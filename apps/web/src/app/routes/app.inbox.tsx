import type { InboxTab } from "@dotteam/shared/contracts/inbox";
import { createFileRoute } from "@tanstack/react-router";
import { inboxTabOf, validateInboxSearch } from "../features/inbox/inbox-definitions";
import { InboxPage } from "../features/inbox/inbox-page";

/**
 * `/app/inbox`: the Inbox (TASK-070). The tab lives in the URL
 * (`?tab=updates`, else Action needed), so Back from an opened item returns
 * to the same tab; a tab change replaces the history entry.
 */
export const Route = createFileRoute("/app/inbox")({
  validateSearch: validateInboxSearch,
  component: InboxRoute,
});

function InboxRoute() {
  const tab = inboxTabOf(Route.useSearch());
  const navigate = Route.useNavigate();
  function changeTab(next: InboxTab) {
    void navigate({ search: next === "updates" ? { tab: "updates" } : {}, replace: true });
  }
  return <InboxPage tab={tab} onTabChange={changeTab} />;
}
