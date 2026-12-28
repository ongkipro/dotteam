import type { MyWorkResponse } from "@dotteam/shared/contracts/inbox";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { personName } from "@/components/execution/logic/task-labels";
import { TaskRow } from "@/components/execution/task-row";
import { useMyWork } from "../../api/inbox";
import { useUpdateFeed } from "../../api/updates";
import { formatWibInstant } from "../../lib/format";
import { isAmended } from "../project-updates/update-display";
import { attentionState, FAILED_STATE_CLASS, type AttentionState } from "./attention-state";
import { BOUNDED_LOADING_PULSE, OVERVIEW_LIST_LIMIT, urgentWorkText } from "./overview-definitions";
import { StaleNotice } from "./overview-section";

// The UI-01 daily sections (`ui.workspace-overview`, TASK-069, `B02-L2-22`):
// "My next work", the first five rows of `GET /api/v1/me/work` in its group
// order (Review, Overdue, Due today, Next 7 days, Later, No due date, Not
// ready), as kit `TaskRow`s; and "Latest updates", the five newest posted
// updates of the projects the member sees. Each keeps its own loading, empty,
// error and stale state, like the TASK-045 sections, so a failure never hides
// the counts.

/** One section with its own loading, empty, error and stale state. */
export function DailySection({
  section,
  title,
  state,
  isEmpty = false,
  loadingLabel,
  errorTitle,
  empty,
  onRetry,
  retrying,
  viewAll,
  children,
}: {
  section: string;
  title: string;
  state: AttentionState;
  /** The list that shows after a failed refresh has no row. */
  isEmpty?: boolean;
  loadingLabel: string;
  errorTitle: string;
  empty: { title: string; description: string };
  onRetry: () => void;
  retrying: boolean;
  viewAll: { label: string; to: "/app/work" | "/app/updates" | "/app/messages" | "/app/messages/saved" };
  children: ReactNode;
}) {
  const headingId = useId();
  let content;
  switch (state) {
    case "loading":
      content = <DataState state="loading" label={loadingLabel} rows={3} className={`py-0 ${BOUNDED_LOADING_PULSE}`} />;
      break;
    case "error":
      content = <DataState state="error" title={errorTitle} onRetry={onRetry} retrying={retrying} className={FAILED_STATE_CLASS} />;
      break;
    case "empty":
      content = <DataState state="empty" title={empty.title} description={empty.description} className="py-0" />;
      break;
    case "ready":
    case "stale":
      content = (
        <>
          {isEmpty ? <DataState state="empty" title={empty.title} description={empty.description} className="py-0" /> : children}
          {state === "stale" ? (
            <StaleNotice onRetry={onRetry} retrying={retrying}>
              Could not refresh. This list may be out of date.
            </StaleNotice>
          ) : null}
          <Link
            to={viewAll.to}
            data-slot="overview-view-all"
            className="inline-flex min-h-11 items-center self-start rounded-md text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
          >
            {viewAll.label}
          </Link>
        </>
      );
      break;
  }
  return (
    <section aria-labelledby={headingId} data-overview-section={section} data-section-state={state} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        {title}
      </h2>
      {content}
    </section>
  );
}

/** The first `limit` rows of My Work across its groups, in group order, each with its group. */
export function nextWorkRows(work: MyWorkResponse, limit: number) {
  return work.groups.flatMap((group) => group.items.map((item) => ({ group: group.group, item }))).slice(0, limit);
}

export function MyNextWorkSection() {
  const work = useMyWork();
  const navigate = useNavigate();
  const rows = work.data === undefined ? [] : nextWorkRows(work.data, OVERVIEW_LIST_LIMIT);
  return (
    <DailySection
      section="my-next-work"
      title="My next work"
      state={attentionState(work, rows.length)}
      isEmpty={rows.length === 0}
      loadingLabel="Loading my next work…"
      errorTitle="Your work could not be loaded."
      empty={{ title: "Nothing assigned to you", description: "Tasks assigned to you and reviews waiting for you appear here." }}
      onRetry={() => void work.refetch()}
      retrying={work.isFetching}
      viewAll={{ label: "Open My Work", to: "/app/work" }}
    >
      {work.data === undefined ? null : (
        <p data-slot="overview-urgent-work" className="text-sm text-text-secondary">
          {urgentWorkText(work.data)}
        </p>
      )}
      <ul className="divide-y divide-border rounded-lg border border-border bg-background">
        {rows.map(({ group, item }) => (
          <li key={item.id} data-row-id={item.id} data-work-group={group} className="flex flex-col">
            <TaskRow
              task={item}
              today={work.data!.today}
              onOpen={(task) => void navigate({ to: "/app/tasks/$taskId", params: { taskId: task.id } })}
              // The title is the only way into the task here, so it is a full touch target.
              className="rounded-lg pb-1 md:pb-1 max-md:[&_[data-peek-trigger]]:min-h-11"
            />
            <p className="px-4 pb-2.5 text-sm text-text-secondary [overflow-wrap:anywhere]">
              {item.projectName}
            </p>
          </li>
        ))}
      </ul>
    </DailySection>
  );
}

export function LatestUpdatesSection() {
  const feed = useUpdateFeed();
  const updates = (feed.data?.pages[0]?.items ?? []).slice(0, OVERVIEW_LIST_LIMIT);
  return (
    <DailySection
      section="latest-updates"
      title="Latest updates"
      state={attentionState(feed, updates.length)}
      isEmpty={updates.length === 0}
      loadingLabel="Loading latest updates…"
      errorTitle="Latest updates could not be loaded."
      empty={{ title: "No updates yet", description: "Updates posted on the projects you can see appear here." }}
      onRetry={() => void feed.refetch()}
      retrying={feed.isFetching}
      viewAll={{ label: "View all updates", to: "/app/updates" }}
    >
      <ul className="divide-y divide-border rounded-lg border border-border bg-background">
        {updates.map((update) => (
          <li key={update.id} data-row-id={update.id}>
            <Link
              to="/app/projects/$projectId/updates"
              params={{ projectId: update.project.id }}
              className="flex min-h-13 flex-col gap-0.5 rounded-lg px-4 py-2.5 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:min-h-11"
            >
              <span
                data-slot="overview-update-project"
                className="text-base font-medium break-words text-foreground [overflow-wrap:anywhere] md:text-sm"
              >
                {update.project.name}
              </span>
              <span data-slot="overview-update-summary" className="line-clamp-2 text-sm break-words text-foreground [overflow-wrap:anywhere]">
                {update.summary}
              </span>
              <span className="text-sm text-text-secondary">
                {personName(update.author.name)}
                {update.postedAt !== null ? (
                  <>
                    {" · "}
                    <time dateTime={update.postedAt} className="tabular-nums">
                      {formatWibInstant(update.postedAt)}
                    </time>
                  </>
                ) : null}
                {isAmended(update) ? " · Amended" : null}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </DailySection>
  );
}
