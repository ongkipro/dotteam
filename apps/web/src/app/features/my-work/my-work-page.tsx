import type { CalendarDate } from "@dotteam/shared";
import type { MyWorkGroupItems, MyWorkItem } from "@dotteam/shared/contracts/inbox";
import { Link, useMatches } from "@tanstack/react-router";
import { CircleCheck } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { TaskCard } from "@/components/execution/task-card";
import { TaskRow } from "@/components/execution/task-row";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { useMyWork } from "../../api/inbox";
import { CheckinCard } from "../daily-checkin/checkin-card";
import { useShellMe } from "../shell/use-shell-me";
import { readFailed, useFeaturesPending, useMessagesFeature } from "../workspace-overview/attention-state";
import { useKeptPlace } from "../workspace-overview/use-kept-place";
import { TaskDetailSheet } from "../task-detail/task-detail-sheet";
import {
  canStartFromMyWork,
  isAllCaughtUp,
  MY_WORK_GROUP_HEADINGS,
  myWorkState,
  visibleMyWorkGroups,
  type MyWorkState,
} from "./my-work-definitions";
import { SavedMessagesSection } from "./saved-messages";
import { useRefreshOnWrites } from "./use-refresh-on-writes";
import { useStartTask } from "./use-start-task";

// UI-05 My Work (`ui.my-work`, TASK-071, AC-03, AC-16, AC-17): the daily
// check-in card, then the caller's review queue and open assigned tasks in
// the API's groups (Needs my review, Overdue, Due today, Next 7 days, Later,
// No due date, Not ready), empty groups hidden. From 768 px a group is a
// dense list of kit `TaskRow`s, below it a stack of kit `TaskCard`s. A task
// title opens `TaskDetailSheet` through `?task=` (the list and its scroll
// stay; focus returns to the title); Open goes to the full task page; Start
// moves the caller's own Ready task to In progress in place. Any confirmed
// write refreshes My Work. No count of activity, no score, no leaderboard.
// TASK-118: the latest saved messages follow the work while `saves` is on.

/** Touch target below 768 px, the contract's 36 px from `md`. */
const ACTION_BUTTON_CLASS = "h-11 md:h-9";

function useRouteId(): string | undefined {
  return useMatches({ select: (matches) => matches.at(-1)?.routeId });
}

function ItemActions({
  item,
  canStart,
  starting,
  startDisabled,
  onStart,
}: {
  item: MyWorkItem;
  canStart: boolean;
  starting: boolean;
  startDisabled: boolean;
  onStart: (item: MyWorkItem) => void;
}) {
  return (
    <div data-slot="my-work-actions" className="flex shrink-0 items-center gap-2">
      {canStart ? (
        <Button
          type="button"
          variant="outline"
          className={ACTION_BUTTON_CLASS}
          disabled={startDisabled}
          onClick={() => onStart(item)}
        >
          {starting ? "Starting…" : "Start"}
          <span className="sr-only"> {item.title}</span>
        </Button>
      ) : null}
      <Link
        to="/app/tasks/$taskId"
        params={{ taskId: item.id }}
        className={cn(
          "inline-flex h-11 items-center rounded-md px-3 text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring md:h-9",
          !canStart && "md:-my-1.5",
        )}
      >
        Open<span className="sr-only"> {item.title}</span>
      </Link>
    </div>
  );
}

function MyWorkItemEntry({
  item,
  group,
  today,
  compact,
  userId,
  start,
  focusTitle,
  onTitleFocused,
  onOpen,
}: {
  item: MyWorkItem;
  group: MyWorkGroupItems["group"];
  today: CalendarDate;
  compact: boolean;
  userId: string;
  start: ReturnType<typeof useStartTask> & { onStart: (item: MyWorkItem) => void };
  /** Focus moves to this row's title once Start has gone (the task started). */
  focusTitle: boolean;
  /** Called once the title took focus, so focus moves once per Start. */
  onTitleFocused: (taskId: string) => void;
  onOpen: (task: MyWorkItem) => void;
}) {
  const entryRef = useRef<HTMLLIElement>(null);
  const canStart = canStartFromMyWork(item, userId);
  const failure = start.failures.get(item.id);

  useEffect(() => {
    if (!focusTitle || canStart) return;
    const title = entryRef.current?.querySelector<HTMLElement>("[data-peek-trigger]");
    if (title === null || title === undefined) return;
    title.focus();
    onTitleFocused(item.id);
  }, [focusTitle, canStart, onTitleFocused, item.id]);

  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <p data-slot="my-work-project" className="min-w-0 text-sm text-text-secondary [overflow-wrap:anywhere]">
        {item.projectName}
      </p>
      <ItemActions
        item={item}
        canStart={canStart}
        starting={start.pendingTaskId === item.id}
        startDisabled={start.pendingTaskId !== null}
        onStart={start.onStart}
      />
    </div>
  );

  return (
    <li
      ref={entryRef}
      data-slot="my-work-item"
      data-task-id={item.id}
      data-work-group={group}
      className={cn(
        compact
          ? "flex flex-col gap-2 rounded-lg border border-border bg-background p-3"
          : "flex flex-col gap-1 py-3",
      )}
    >
      {compact ? (
        <TaskCard task={item} today={today} onOpen={onOpen} className="rounded-none border-0 p-0" />
      ) : (
        <TaskRow task={item} today={today} onOpen={onOpen} className="min-h-0 py-0 md:min-h-0 md:py-0 xl:py-0" />
      )}
      <div className={compact ? undefined : "px-4"}>{footer}</div>
      {failure !== undefined ? (
        <p role="alert" data-slot="my-work-start-error" className={cn("text-sm text-danger-text", !compact && "px-4 pb-2")}>
          {failure}
        </p>
      ) : null}
    </li>
  );
}

function MyWorkGroupSection({
  group,
  today,
  compact,
  userId,
  start,
  focusTaskId,
  onTitleFocused,
  onOpen,
}: {
  group: MyWorkGroupItems;
  today: CalendarDate;
  compact: boolean;
  userId: string;
  start: ReturnType<typeof useStartTask> & { onStart: (item: MyWorkItem) => void };
  focusTaskId: string | null;
  onTitleFocused: (taskId: string) => void;
  onOpen: (task: MyWorkItem) => void;
}) {
  const headingId = useId();
  const heading = MY_WORK_GROUP_HEADINGS[group.group];
  return (
    <section aria-labelledby={headingId} data-work-group-section={group.group} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-base leading-6 font-semibold text-foreground">
        {heading}
      </h2>
      <ul
        aria-labelledby={headingId}
        className={cn(
          compact ? "flex flex-col gap-2" : "divide-y divide-border overflow-hidden rounded-lg border border-border bg-background",
        )}
      >
        {group.items.map((item) => (
          <MyWorkItemEntry
            key={item.id}
            item={item}
            group={group.group}
            today={today}
            compact={compact}
            userId={userId}
            start={start}
            focusTitle={focusTaskId === item.id}
            onTitleFocused={onTitleFocused}
            onOpen={onOpen}
          />
        ))}
      </ul>
    </section>
  );
}

export function MyWorkPage({
  openTaskId,
  onOpenTask,
  onCloseTask,
}: {
  /** The `?task=` value: the task shown in `TaskDetailSheet`. */
  openTaskId: string | undefined;
  onOpenTask: (taskId: string) => void;
  onCloseTask: () => void;
}) {
  const me = useShellMe();
  const work = useMyWork();
  const compact = useIsMobile();
  useRefreshOnWrites();
  const savesOn = useMessagesFeature("saves");
  const featuresPending = useFeaturesPending();
  const sectionsRef = useRef<HTMLDivElement>(null);
  useKeptPlace(sectionsRef);
  /** The task whose Start was pressed: its title takes focus once Start has gone. */
  const [focusAfterStart, setFocusAfterStart] = useState<string | null>(null);
  const clearFocusAfterStart = useCallback(
    (taskId: string) => setFocusAfterStart((current) => (current === taskId ? null : current)),
    [],
  );
  const startTask = useStartTask({ onRefused: () => work.refetch() });
  const start = {
    ...startTask,
    onStart: (item: MyWorkItem) => {
      setFocusAfterStart(item.id);
      void startTask.start(item).then((started) => {
        if (!started) setFocusAfterStart(null);
      });
    },
  };

  const state: MyWorkState = myWorkState(work);
  let body;
  switch (state) {
    case "loading":
      body = (
        <DataState state="loading" label="Loading My Work…" rows={5} className="py-0 [&_[data-slot=skeleton]]:animate-none" />
      );
      break;
    case "error":
      body = (
        <DataState
          state="error"
          title="My Work could not be loaded."
          onRetry={() => void work.refetch()}
          retrying={work.isFetching}
          className="py-0"
        />
      );
      break;
    case "nothing-assigned":
      body = (
        <DataState
          state="empty"
          title="Nothing assigned to you"
          description="Tasks assigned to you and reviews waiting for you appear here."
          className="py-0"
        />
      );
      break;
    case "ready": {
      const data = work.data!;
      body = (
        <>
          {isAllCaughtUp(data) ? (
            <p data-slot="my-work-caught-up" className="inline-flex items-center gap-2 text-sm text-text-secondary">
              <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-info-text" />
              All caught up: nothing waits for your review, is overdue or is due today.
            </p>
          ) : null}
          {visibleMyWorkGroups(data).map((group) => (
            <MyWorkGroupSection
              key={group.group}
              group={group}
              today={data.today}
              compact={compact}
              userId={me.user.id}
              start={start}
              focusTaskId={focusAfterStart}
              onTitleFocused={clearFocusAfterStart}
              onOpen={(task) => onOpenTask(task.id)}
            />
          ))}
          {data.truncated ? (
            <p data-slot="my-work-truncated" className="text-sm text-text-secondary">
              Only the first tasks are shown. Open a project's task list to see the rest.
            </p>
          ) : null}
        </>
      );
      break;
    }
  }

  return (
    <main
      data-route-id={useRouteId()}
      data-my-work-state={state}
      data-my-work-layout={compact ? "cards" : "rows"}
      className="flex min-w-0 flex-col gap-6 bg-background p-4 md:p-6"
    >
      <h1 className="text-2xl leading-8 font-semibold text-foreground">My Work</h1>
      <CheckinCard />
      <div
        ref={sectionsRef}
        data-slot="my-work-groups"
        data-sections-pending={featuresPending || undefined}
        className="flex flex-col gap-6"
      >
        {readFailed(work) && work.data !== undefined ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-text-secondary">
            My Work could not be refreshed. This list may be out of date.
            <Button
              type="button"
              variant="outline"
              className={ACTION_BUTTON_CLASS}
              aria-disabled={work.isFetching}
              onClick={() => {
                if (!work.isFetching) void work.refetch();
              }}
            >
              Try again
            </Button>
          </div>
        ) : null}
        {body}
        {savesOn ? <SavedMessagesSection /> : null}
      </div>
      <TaskDetailSheet taskId={openTaskId} onClose={onCloseTask} />
    </main>
  );
}
