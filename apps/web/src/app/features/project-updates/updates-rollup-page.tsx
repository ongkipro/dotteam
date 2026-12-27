import { isLeader } from "@dotteam/shared";
import type { Checkin } from "@dotteam/shared/contracts/updates";
import { Link, useMatches } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { TaskStatusLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCheckins, useUpdateFeed } from "../../api/updates";
import { formatCalendarDate } from "../../lib/format";
import { useShellMe } from "../shell/use-shell-me";
import { PlainText } from "./update-display";
import { UpdateEntry } from "./update-entry";
import { UPDATES_ROLLUP_TAB_LABELS, UPDATES_ROLLUP_TABS, type UpdatesRollupTab } from "./updates-rollup-search";
import { WeeklySummaryPanel } from "./weekly-summary-panel";

// `/app/updates` (`ui.project-updates`, TASK-069, `docs/spec/04`
// §Synchronization boundaries): the posted updates of every project the member
// sees, newest first, and "My check-ins", both read from the same update and
// check-in records UI-04 and the check-in API write, so nothing is reported
// twice. Read only here: updates are written on the project Updates tab, and
// check-in authoring arrives with TASK-071. TASK-093 (`B03-L2-14`): two tabs,
// Project updates and Weekly summary (`?tab=summary`), the latter with the
// leader-only Missing check-ins (never rendered for Staff).

/** `data-rollup-state` of the page `main` (the feed's state). */
export type UpdatesRollupState = "loading" | "error" | "empty" | "ready";

const CHECKIN_TASKS_PREVIEW = 5;

function CheckinItem({ checkin }: { checkin: Checkin }) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const collapsible = checkin.tasks.length > CHECKIN_TASKS_PREVIEW;
  const shown = collapsible && !expanded ? checkin.tasks.slice(0, CHECKIN_TASKS_PREVIEW) : checkin.tasks;
  return (
    <li data-checkin-id={checkin.id} className="flex flex-col gap-2 py-4 first:pt-0">
      <h3 className="text-sm font-semibold text-foreground">
        <time dateTime={checkin.wibDate} className="tabular-nums">
          {formatCalendarDate(checkin.wibDate)}
        </time>
      </h3>
      {checkin.note !== "" ? <PlainText text={checkin.note} className="text-sm" /> : null}
      {checkin.tasks.length > 0 ? (
        <>
          <ul id={listId} className="flex flex-col gap-2.5">
            {shown.map((item) => (
              <li key={item.task.id} className="flex flex-col gap-1.5 text-sm">
                <Link
                  to="/app/tasks/$taskId"
                  params={{ taskId: item.task.id }}
                  className="inline-flex min-h-11 items-center self-start rounded-sm font-medium break-words text-brand underline-offset-4 outline-none [overflow-wrap:anywhere] hover:text-brand-hover hover:underline focus-visible:text-brand-hover focus-visible:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-6"
                >
                  {item.task.title}
                  <ChevronRight aria-hidden="true" className="ms-0.5 size-3.5 shrink-0 text-brand/75" />
                </Link>
                <span className="flex flex-wrap items-center gap-x-2 text-text-secondary">
                  <span className="[overflow-wrap:anywhere]">{item.project.name}</span>·
                  <TaskStatusLabel status={item.toStatus} />
                </span>
              </li>
            ))}
          </ul>
          {collapsible ? (
            <Button
              type="button"
              variant="link"
              aria-expanded={expanded}
              aria-controls={listId}
              className="h-11 self-start px-0 md:h-9"
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? "Show fewer task changes" : `Show all ${checkin.tasks.length} task changes`}
            </Button>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-text-secondary">No task changed status that day.</p>
      )}
    </li>
  );
}

function MyCheckinsSection({ userId }: { userId: string }) {
  const headingId = useId();
  const checkins = useCheckins(userId);
  const items = checkins.data?.pages.flatMap((page) => page.items) ?? [];
  let content;
  if (checkins.isPending) {
    content = <DataState state="loading" label="Loading your check-ins…" rows={2} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  } else if (checkins.isError && checkins.data === undefined) {
    content = (
      <DataState
        state="error"
        title="Your check-ins could not be loaded."
        onRetry={() => void checkins.refetch()}
        retrying={checkins.isFetching}
        className="py-0"
      />
    );
  } else if (items.length === 0) {
    content = (
      <DataState
        state="empty"
        title="No check-ins yet"
        description="Your daily check-ins appear here, newest first, with the tasks that changed status that day."
        className="py-0"
      />
    );
  } else {
    content = (
      <>
        <ol className="flex flex-col divide-y divide-border">
          {items.map((checkin) => (
            <CheckinItem key={checkin.id} checkin={checkin} />
          ))}
        </ol>
        {checkins.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 self-start md:h-9"
            disabled={checkins.isFetchingNextPage}
            onClick={() => void checkins.fetchNextPage()}
          >
            {checkins.isFetchingNextPage ? "Loading more…" : "Load older check-ins"}
          </Button>
        ) : null}
      </>
    );
  }
  return (
    <section
      aria-labelledby={headingId}
      data-rollup-section="checkins"
      className="flex min-w-0 flex-col gap-3 lg:border-s lg:border-border lg:ps-6"
    >
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        My check-ins
      </h2>
      {content}
    </section>
  );
}

/**
 * `/app/updates`: the tab comes from the URL, so Back from an opened update
 * or project returns to it. `data-rollup-state` stays the feed's state.
 */
export function UpdatesRollupPage({
  tab,
  onTabChange,
}: {
  tab: UpdatesRollupTab;
  onTabChange: (tab: UpdatesRollupTab) => void;
}) {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const me = useShellMe();
  const leader = isLeader({ id: me.user.id, role: me.membership.role, capabilities: [] });
  const feed = useUpdateFeed();
  const feedHeadingId = useId();
  const updates = feed.data?.pages.flatMap((page) => page.items) ?? [];

  let state: UpdatesRollupState;
  if (feed.isPending) state = "loading";
  else if (feed.isError && feed.data === undefined) state = "error";
  else state = updates.length === 0 ? "empty" : "ready";

  let content;
  if (state === "loading") {
    content = <DataState state="loading" label="Loading updates…" rows={3} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  } else if (state === "error") {
    content = (
      <DataState
        state="error"
        title="Updates could not be loaded."
        onRetry={() => void feed.refetch()}
        retrying={feed.isFetching}
        className="py-0"
      />
    );
  } else if (state === "empty") {
    content = (
      <DataState
        state="empty"
        title="No updates yet"
        description="Updates posted on the projects you can see appear here, newest first."
        className="py-0"
      />
    );
  } else {
    content = (
      <>
        <div data-slot="update-feed" className="flex flex-col divide-y divide-border">
          {updates.map((update) => (
            <UpdateEntry key={update.id} update={update} showProject />
          ))}
        </div>
        {feed.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 self-start md:h-9"
            disabled={feed.isFetchingNextPage}
            onClick={() => void feed.fetchNextPage()}
          >
            {feed.isFetchingNextPage ? "Loading more…" : "Load older updates"}
          </Button>
        ) : null}
        {feed.isFetchNextPageError ? (
          <p role="alert" className="text-sm text-danger-text">
            Older updates could not be loaded. Try again.
          </p>
        ) : null}
      </>
    );
  }

  return (
    <main
      data-route-id={routeId}
      data-rollup-state={state}
      data-rollup-tab={tab}
      className="flex flex-col gap-6 bg-background p-4 md:p-6"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl leading-8 font-semibold text-foreground">Updates</h1>
        <p data-slot="rollup-scope" className="text-sm text-text-secondary">
          Posted updates from projects you can see, and your daily check-ins
        </p>
      </div>
      <Tabs value={tab} onValueChange={(value) => onTabChange(value === "summary" ? "summary" : "updates")}>
        <TabsList className="h-11 md:h-9">
          {UPDATES_ROLLUP_TABS.map((value) => (
            <TabsTrigger key={value} value={value} className="min-w-11 px-4 md:px-3">
              {UPDATES_ROLLUP_TAB_LABELS[value]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="updates" className="pt-4">
          <div className="grid min-w-0 grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_24rem]">
            <section aria-labelledby={feedHeadingId} data-rollup-section="feed" className="flex min-w-0 flex-col gap-4">
              <h2 id={feedHeadingId} className="text-lg leading-6 font-semibold text-foreground">
                Project updates
              </h2>
              {content}
            </section>
            <MyCheckinsSection userId={me.user.id} />
          </div>
        </TabsContent>
        <TabsContent value="summary" className="pt-4">
          <WeeklySummaryPanel leader={leader} />
        </TabsContent>
      </Tabs>
    </main>
  );
}
