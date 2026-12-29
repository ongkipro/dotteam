import type { ProjectListItem } from "@dotteam/shared/contracts/projects";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useMatches } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useRef } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { conversationQueryKeys } from "../../api/conversations";
import { coordinationQueryKeys } from "../../api/coordination";
import { myWorkQueryKeys } from "../../api/inbox";
import { projectQueryKeys, useProjectList, useProjectSummary } from "../../api/projects";
import { updateQueryKeys } from "../../api/updates";
import { formatWibInstant } from "../../lib/format";
import { useShellMe } from "../shell/use-shell-me";
import { attentionState, BUSY_BUTTON_CLASS, neverRead, readFailed, useFeaturesPending, useMessagesFeature } from "./attention-state";
import { RecentConversationsSection } from "./overview-conversations";
import { OverviewCounts, PortfolioHealth, type OverviewCountsState } from "./overview-counts";
import { PendingHandoversSection } from "./overview-handovers";
import { LatestUpdatesSection, MyNextWorkSection } from "./overview-daily-sections";
import {
  isLeaderRole,
  lifecycleLabel,
  NEEDS_ATTENTION_SEARCH,
  OVERVIEW_LIST_LIMIT,
  overviewScopeLabel,
  projectCountText,
  RECENT_PROJECTS_SEARCH,
  teamNames,
  type ProjectSummary,
} from "./overview-definitions";
import { OverviewProjectList, StaleNotice } from "./overview-section";
import { useKeptPlace } from "./use-kept-place";

// UI-01 Workspace Overview, Batch 01 slice (`ui.workspace-overview`,
// TASK-045). Reads only the TASK-039 summary and list hooks, so every count,
// list and drill-down shares the Worker's visibility rule and filters.
//
// - Leaders (owner, Director, CTO): header with scope and "as of <WIB instant>",
//   Needs attention (needs-owner projects), the four counts, then the five
//   most recently updated projects.
// - Staff: header, their projects first, then the same counts.
//
// Batch 02 (TASK-069, `B02-L2-22`) adds "My next work" (the first five rows of
// My Work) and "Latest updates" (the five newest posted updates), in the
// `docs/spec/04` UI-01 reading order: leaders read attention and their review
// queue before the counts and updates last; Staff read their next work first,
// then their projects before the counts. Check-in, workload and
// finance widgets stay omitted until their records exist (DEC-018). Each
// section keeps its own loading, error and stale state, so a partial failure
// leaves the other sections in place.
//
// Batch 03 (TASK-092, DEC-022, AC-15) adds "Portfolio health" (the summary's
// effective live health counts with their WIB `computedAt`, each drilling
// down to UI-02 filtered by health) beside the project counts, and "Pending
// handovers" (awaiting the receiving team's Acknowledge): leaders read it
// with their attention items, Staff after the counts.
//
// TASK-118 (AC-27, `HM-R5`): "My next work" counts what is urgent beyond its
// five rows, "Recent conversations" links to the reader's own rooms while
// `rooms` is on, last so that it moves nothing when it loads, and Back finds
// the control that was opened.

/** `data-overview-state` of the page `main`. */
export type WorkspaceOverviewState = "ready" | "no-projects";

function describeRecent(project: ProjectListItem) {
  return (
    <>
      {lifecycleLabel(project.lifecycle)} · Updated{" "}
      <time dateTime={project.updatedAt} className="tabular-nums">
        {formatWibInstant(project.updatedAt)}
      </time>
      {project.needsOwner ? <span className="font-medium text-warning-text"> · Needs owner</span> : null}
    </>
  );
}

function describeNeedsOwner(project: ProjectListItem) {
  const teams = teamNames(project);
  return (
    <>
      <span className="font-medium text-warning-text">Needs an accountable owner</span>
      {teams ? ` · ${teams}` : null}
    </>
  );
}

/**
 * Whether rows exist past the ones a section shows. The first page is the
 * newest `PAGE_LIMIT_DEFAULT` rows, so either it holds more than the section
 * shows or a further page exists.
 */
function hasMoreRows(page: { items: readonly unknown[]; nextCursor: string | null } | undefined): boolean {
  return page !== undefined && (page.items.length > OVERVIEW_LIST_LIMIT || page.nextCursor !== null);
}

/** Leaders: the five most recently updated projects. Staff: the same list, named as their projects. */
function RecentProjectsSection({ leader, summary }: { leader: boolean; summary: ProjectSummary | undefined }) {
  const query = useProjectList(RECENT_PROJECTS_SEARCH);
  const firstPage = query.data?.pages[0];
  const projects = firstPage?.items ?? [];
  return (
    <OverviewProjectList
      section={leader ? "recent" : "your-projects"}
      title={leader ? "Recently updated" : "Your projects"}
      state={attentionState(query, projects.length)}
      projects={projects}
      describe={describeRecent}
      empty={{ title: "No projects yet" }}
      errorTitle="Projects could not be loaded."
      viewAll={
        hasMoreRows(firstPage)
          ? {
              label: summary === undefined ? "View all projects" : `View all ${projectCountText(summary.total)}`,
              search: RECENT_PROJECTS_SEARCH,
            }
          : null
      }
      onRetry={() => void query.refetch()}
      retrying={query.isFetching}
    />
  );
}

/** Leaders only: projects that need an accountable owner. */
function NeedsAttentionSection({ summary }: { summary: ProjectSummary | undefined }) {
  const query = useProjectList(NEEDS_ATTENTION_SEARCH);
  const firstPage = query.data?.pages[0];
  const projects = firstPage?.items ?? [];
  return (
    <OverviewProjectList
      section="needs-attention"
      title="Needs attention"
      state={attentionState(query, projects.length)}
      projects={projects}
      describe={describeNeedsOwner}
      empty={{
        title: "Nothing needs attention",
        description: "Every project you can see has an accountable owner.",
      }}
      errorTitle="Projects that need attention could not be loaded."
      // Never hide extra urgent items without a count (docs/spec/03 Dashboard hierarchy).
      viewAll={
        hasMoreRows(firstPage)
          ? {
              label:
                summary === undefined
                  ? "View all projects that need an owner"
                  : `View all ${projectCountText(summary.needsOwner)} that need an owner`,
              search: NEEDS_ATTENTION_SEARCH,
            }
          : null
      }
      onRetry={() => void query.refetch()}
      retrying={query.isFetching}
    />
  );
}

export function WorkspaceOverviewPage() {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const me = useShellMe();
  const leader = isLeaderRole(me.membership.role);
  const queryClient = useQueryClient();
  const mainRef = useRef<HTMLElement>(null);
  useKeptPlace(mainRef);
  const roomsOn = useMessagesFeature("rooms");
  const featuresPending = useFeaturesPending();
  const summaryQuery = useProjectSummary();
  const refreshing = useIsFetching({ queryKey: projectQueryKeys.all }) > 0;
  const summary = summaryQuery.data;

  let countsState: OverviewCountsState;
  if (summary === undefined) countsState = neverRead(summaryQuery) ? "error" : "loading";
  else if (readFailed(summaryQuery)) countsState = "stale";
  else countsState = "ready";

  /** Refetches the summary and every list on the page together. */
  function refresh() {
    void queryClient.refetchQueries({ queryKey: projectQueryKeys.all, type: "active" });
    void queryClient.refetchQueries({ queryKey: myWorkQueryKeys.all, type: "active" });
    void queryClient.refetchQueries({ queryKey: updateQueryKeys.feed(), type: "active" });
    void queryClient.refetchQueries({ queryKey: coordinationQueryKeys.all, type: "active" });
    void queryClient.refetchQueries({ queryKey: conversationQueryKeys.list(), type: "active" });
  }

  const state: WorkspaceOverviewState = summary !== undefined && summary.total === 0 ? "no-projects" : "ready";

  const summaryState = {
    summary,
    state: countsState,
    onRetry: () => void summaryQuery.refetch(),
    retrying: summaryQuery.isFetching,
  };
  const counts = (
    <>
      <PortfolioHealth {...summaryState} />
      <OverviewCounts {...summaryState} />
    </>
  );
  const handovers = <PendingHandoversSection role={me.membership.role} />;

  let body;
  if (state === "no-projects") {
    body = (
      <>
        {countsState === "stale" && summary !== undefined ? (
          <StaleNotice onRetry={() => void summaryQuery.refetch()} retrying={summaryQuery.isFetching}>
            Could not refresh. This is as of {formatWibInstant(summary.computedAt)}.
          </StaleNotice>
        ) : null}
        <DataState
          state="empty"
          title="No projects yet"
          description={
            leader
              ? "Projects you can see appear here. Create the first one from Projects."
              : "Projects of your teams appear here once the owner, a Director or a CTO creates them."
          }
          className="py-0"
        />
      </>
    );
  } else if (leader) {
    body = (
      <>
        <NeedsAttentionSection summary={summary} />
        {handovers}
        <MyNextWorkSection />
        {counts}
        <RecentProjectsSection leader summary={summary} />
        <LatestUpdatesSection />
      </>
    );
  } else {
    body = (
      <>
        <MyNextWorkSection />
        <RecentProjectsSection leader={false} summary={summary} />
        {counts}
        {handovers}
        <LatestUpdatesSection />
      </>
    );
  }

  return (
    <main
      ref={mainRef}
      data-route-id={routeId}
      data-overview-state={state}
      data-sections-pending={featuresPending || undefined}
      data-overview-layout={leader ? "leader" : "staff"}
      className="flex min-w-0 flex-col gap-8 bg-background p-4 md:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl leading-8 font-semibold text-foreground">Overview</h1>
          <p data-slot="overview-scope" className="text-sm text-text-secondary">
            {overviewScopeLabel(me.membership.role)}
            {summary ? (
              <>
                {" · as of "}
                <time dateTime={summary.computedAt} className="tabular-nums">
                  {formatWibInstant(summary.computedAt)}
                </time>
              </>
            ) : null}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          className={`h-11 md:h-9 ${BUSY_BUTTON_CLASS}`}
          aria-disabled={refreshing}
          onClick={() => {
            if (!refreshing) refresh();
          }}
        >
          <RefreshCw aria-hidden="true" />
          {refreshing ? "Refreshing…" : "Refresh"}
        </Button>
      </div>
      {body}
      {/* A channel belongs to a team, so it is there without a project; one place, so it stays mounted. */}
      {roomsOn ? <RecentConversationsSection hideEmpty={state === "no-projects"} /> : null}
    </main>
  );
}
