import { isLeader } from "@dotteam/shared";
import type { TaskListItem } from "@dotteam/shared/contracts/tasks";
import { useMatches } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { DataState } from "@/components/data-state/data-state";
import { wibToday } from "@/components/execution/logic/due-date";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useProject } from "../../api/projects";
import { useProjectPeople, useProjectTasks } from "../../api/tasks";
import { useShellMe } from "../shell/use-shell-me";
import { useShellTier } from "../shell/use-shell-tier";
import { MoveToMenu } from "./move-to-menu";
import { NewTaskDialog } from "./new-task-dialog";
import {
  applySearchPatch,
  BOARD_STATUSES,
  clearFilters,
  hasActiveFilters,
  listFiltersOf,
  type ProjectTasksSearch,
  type ProjectTasksSearchPatch,
  type TaskView,
} from "./project-tasks-search";
import { TaskBoard } from "./task-board";
import { TaskCardList, TaskTable } from "./task-list-views";
import { TasksToolbar } from "./tasks-toolbar";
import { isClosedProjectLifecycle, type MoveActor } from "./task-moves";
import { useTaskMoves } from "./use-task-moves";

// Project Tasks tab (`ui.project-tasks`, TASK-072, FR-04, AC-03, AC-17):
// search and filters in the URL, the task list (`DataTable` from 768 px,
// kit cards below) and from 1024 px the Kanban board, "New task", and the
// "Move to" status actions. The project layout (TASK-055) renders the
// neutral not-found for a hidden project; the task reads start only once the
// project has loaded, so a hidden project never shows a task. A row or card
// opens `TaskDetailSheet` through `?task=` (hosted by the route).

/** `data-tasks-state` of `[data-tasks-content]`. */
export type ProjectTasksState = "loading" | "error" | "empty" | "filtered-empty" | "ready";
/** `data-tasks-view` of `[data-tasks-content]`: what renders the tasks. */
export type ProjectTasksRender = "table" | "cards" | "board";

const NO_ANIMATION = "[&_[data-slot=skeleton]]:animate-none";

/** Follows every page of the project people (the assignee filter needs them all). */
function useAllProjectPeople(projectId: string) {
  const people = useProjectPeople(projectId);
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = people;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);
  const complete = people.isSuccess && !hasNextPage;
  return {
    people: complete ? (people.data?.pages.flatMap((page) => page.items) ?? []) : undefined,
    failed: isError,
  };
}

/** Project name, the page title and (once the project loaded) New task. */
function TasksHeading({
  projectName,
  headingRef,
  children,
}: {
  projectName: string | undefined;
  headingRef: RefObject<HTMLHeadingElement | null>;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <p data-slot="tasks-project-name" className="text-sm break-words text-text-secondary [overflow-wrap:anywhere]">
          {projectName ?? "\u00a0"}
        </p>
        <h1 ref={headingRef} tabIndex={-1} className="text-2xl leading-8 font-semibold text-foreground outline-none">
          Tasks
        </h1>
      </div>
      {children}
    </div>
  );
}

function ProjectTasksContent({
  projectId,
  projectName,
  projectLifecycle,
  search,
  onSearchChange,
  onOpenTask,
  headingRef,
}: {
  projectId: string;
  projectName: string;
  projectLifecycle: string;
  search: ProjectTasksSearch;
  onSearchChange: (next: ProjectTasksSearch) => void;
  onOpenTask: (taskId: string) => void;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const me = useShellMe();
  const tier = useShellTier();
  const [today] = useState(wibToday);
  const [showCanceled, setShowCanceled] = useState(false);
  const [created, setCreated] = useState("");
  const { people, failed: peopleFailed } = useAllProjectPeople(projectId);

  const view: TaskView | null = tier === "sidebar" ? (search.view ?? "list") : null;
  const render: ProjectTasksRender = view === "board" ? "board" : tier === "tabs" ? "cards" : "table";
  const boardStatuses = showCanceled ? [...BOARD_STATUSES, "canceled" as const] : BOARD_STATUSES;
  const tasksQuery = useProjectTasks(projectId, listFiltersOf(search, render === "board" ? { showCanceled } : null));
  const filtered = hasActiveFilters(render === "board" ? { ...search, status: undefined } : search);
  const actor: MoveActor = { userId: me.user.id, role: me.membership.role };
  const moves = useTaskMoves({ actor, projectLifecycle, fallbackFocus: () => headingRef.current?.focus() });
  const leader = isLeader({ id: me.user.id, role: me.membership.role, capabilities: [] });
  const closed = isClosedProjectLifecycle(projectLifecycle);

  const tasks = tasksQuery.data?.pages.flatMap((page) => page.items) ?? [];
  let state: ProjectTasksState;
  if (tasksQuery.isPending) state = "loading";
  else if (tasksQuery.isError && tasksQuery.data === undefined) state = "error";
  else if (tasks.length === 0) state = filtered ? "filtered-empty" : "empty";
  else state = "ready";

  function change(patch: ProjectTasksSearchPatch) {
    onSearchChange(applySearchPatch(search, patch));
  }

  function openTask(task: TaskListItem) {
    onOpenTask(task.id);
  }

  function renderMoveMenu(task: TaskListItem) {
    return (
      <MoveToMenu
        task={task}
        actor={actor}
        projectLifecycle={projectLifecycle}
        busy={moves.busyTaskId === task.id}
        onMove={moves.requestMove}
      />
    );
  }

  let content;
  switch (state) {
    case "loading":
      content = <DataState state="loading" label="Loading tasks…" rows={6} className={`py-0 ${NO_ANIMATION}`} />;
      break;
    case "error":
      content = (
        <DataState
          state="error"
          title="Tasks could not be loaded."
          onRetry={() => void tasksQuery.refetch()}
          retrying={tasksQuery.isFetching}
          className="py-0"
        />
      );
      break;
    case "empty":
      content = (
        <DataState
          state="empty"
          title={render === "board" && !showCanceled ? "No open or done tasks yet" : "No tasks yet"}
          description={
            closed
              ? "This project is closed, so no tasks can be added."
              : leader
                ? "Use New task to add the first task, then assign it."
                : "Use New task to add a task to Backlog. A Director, a CTO or the owner triages it."
          }
          className="py-0"
        />
      );
      break;
    case "filtered-empty":
      content = (
        <DataState
          state="empty"
          title="No tasks match these filters"
          description="Change the search or filters, or reset them to see every task of this project."
          action={
            <Button type="button" variant="outline" className="h-11 md:h-9" onClick={() => onSearchChange(clearFilters(search))}>
              Reset filters
            </Button>
          }
          className="py-0"
        />
      );
      break;
    case "ready":
      content =
        render === "board" ? (
          <TaskBoard
            tasks={tasks}
            statuses={boardStatuses}
            today={today}
            onOpen={openTask}
            onDropTask={moves.dropTask}
            renderMoveMenu={renderMoveMenu}
          />
        ) : render === "table" ? (
          <TaskTable
            tasks={tasks}
            today={today}
            compact={tier === "rail"}
            selectedId={search.task}
            onOpen={openTask}
            renderMoveMenu={renderMoveMenu}
          />
        ) : (
          <TaskCardList tasks={tasks} today={today} onOpen={openTask} renderMoveMenu={renderMoveMenu} />
        );
      break;
  }

  return (
    <div className={cn("flex w-full min-w-0 flex-col gap-6", render !== "board" && "max-w-5xl")}>
      <TasksHeading projectName={projectName} headingRef={headingRef}>
        <NewTaskDialog
          projectId={projectId}
          leader={leader}
          disabledReason={closed ? "This project is closed, so no tasks can be added." : null}
          onCreated={(title) => setCreated(`Task created: ${title}.`)}
        />
      </TasksHeading>
      <TasksToolbar
        search={render === "board" ? { ...search, status: undefined } : search}
        onChange={change}
        onReset={() => onSearchChange(clearFilters(search))}
        showReset={state !== "filtered-empty"}
        people={people}
        peopleFailed={peopleFailed}
        view={view}
        onViewChange={(next) => change({ view: next })}
        showCanceled={showCanceled}
        onShowCanceledChange={setShowCanceled}
      />
      <p role="status" data-slot="tasks-notice" className={moves.notice?.kind === "status" || created !== "" ? "text-sm text-text-secondary" : "sr-only"}>
        {moves.notice?.kind === "status" ? moves.notice.text : created}
      </p>
      {moves.notice?.kind === "alert" ? (
        <p role="alert" data-tasks-move-refusal="" className="rounded-md border border-border px-3 py-2 text-sm text-danger-text">
          {moves.notice.text}
        </p>
      ) : null}
      <div data-tasks-content="" data-tasks-state={state} data-tasks-view={render} className="flex flex-col gap-4">
        {content}
        {state === "ready" && (tasksQuery.hasNextPage || render === "board") ? (
          <div className="flex flex-wrap items-center gap-3">
            {tasksQuery.hasNextPage ? (
              <Button
                type="button"
                variant="outline"
                className="h-11 md:h-9"
                disabled={tasksQuery.isFetchingNextPage}
                onClick={() => void tasksQuery.fetchNextPage()}
              >
                {tasksQuery.isFetchingNextPage ? "Loading more…" : "Load more tasks"}
              </Button>
            ) : null}
            <p className="text-sm text-text-secondary">
              {tasks.length} {tasks.length === 1 ? "task" : "tasks"} loaded
              {tasksQuery.hasNextPage ? "; more are available." : "."}
            </p>
          </div>
        ) : null}
        {tasksQuery.isFetchNextPageError ? (
          <p role="alert" className="text-sm text-danger-text">
            More tasks could not be loaded. Try again.
          </p>
        ) : null}
      </div>
      {moves.element}
    </div>
  );
}

export function ProjectTasksPage({
  projectId,
  search,
  onSearchChange,
  onOpenTask,
}: {
  projectId: string;
  search: ProjectTasksSearch;
  /** Replaces the URL search (filters and view). */
  onSearchChange: (next: ProjectTasksSearch) => void;
  /** Opens `TaskDetailSheet` with `?task=`. */
  onOpenTask: (taskId: string) => void;
}) {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const project = useProject(projectId);
  const heading = useRef<HTMLHeadingElement>(null);
  const projectKnown = project.data !== undefined;
  const pageState: ProjectTasksState | undefined = projectKnown
    ? undefined
    : project.isError
      ? "error"
      : "loading";

  return (
    <main
      data-route-id={routeId}
      data-tasks-page=""
      className="flex min-w-0 flex-col gap-6 bg-background px-4 py-6 md:px-6"
    >
      {project.data !== undefined ? (
        <ProjectTasksContent
          projectId={projectId}
          projectName={project.data.name}
          projectLifecycle={project.data.lifecycle}
          search={search}
          onSearchChange={onSearchChange}
          onOpenTask={onOpenTask}
          headingRef={heading}
        />
      ) : (
        <div className="flex w-full max-w-5xl min-w-0 flex-col gap-6">
          <TasksHeading projectName={undefined} headingRef={heading} />
          <div data-tasks-content="" data-tasks-state={pageState} className="flex flex-col gap-4">
            {pageState === "error" ? (
              <DataState
                state="error"
                title="Tasks could not be loaded."
                onRetry={() => void project.refetch()}
                retrying={project.isFetching}
                className="py-0"
              />
            ) : (
              <DataState state="loading" label="Loading tasks…" rows={6} className={`py-0 ${NO_ANIMATION}`} />
            )}
          </div>
        </div>
      )}
    </main>
  );
}
