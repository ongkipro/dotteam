import { createFileRoute } from "@tanstack/react-router";
import { UpdatesRollupPage } from "../features/project-updates/updates-rollup-page";
import {
  updatesRollupTabOf,
  validateUpdatesRollupSearch,
  type UpdatesRollupTab,
} from "../features/project-updates/updates-rollup-search";

/**
 * `/app/updates`: posted updates across visible projects and My check-ins
 * (TASK-069), and the Weekly summary tab (TASK-093, `B03-L2-14`). The tab
 * lives in the URL (`?tab=summary`, else Project updates); a tab change
 * replaces the history entry.
 */
export const Route = createFileRoute("/app/updates")({
  validateSearch: validateUpdatesRollupSearch,
  component: UpdatesRollupRoute,
});

function UpdatesRollupRoute() {
  const tab = updatesRollupTabOf(Route.useSearch());
  const navigate = Route.useNavigate();
  function changeTab(next: UpdatesRollupTab) {
    void navigate({ search: next === "summary" ? { tab: "summary" } : {}, replace: true });
  }
  return <UpdatesRollupPage tab={tab} onTabChange={changeTab} />;
}
