import type { TeamWorkspace } from "@dotteam/shared/contracts/coordination";
import { taskListQueryString, taskListResponseSchema, type TaskListFilters } from "@dotteam/shared/contracts/tasks";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { DueDate } from "@/components/execution/due-date";
import { BlockedLabel, TaskStatusLabel } from "@/components/execution/task-labels";
import { DataState } from "@/components/data-state/data-state";
import { ApiError, apiRequest } from "../../api/client";
import { coordinationQueryKeys } from "../../api/coordination";
import { taskQueryKeys } from "../../api/tasks";
import { FAILED_STATE_CLASS, neverRead, readFailed } from "../workspace-overview/attention-state";
import { StaleNotice } from "../workspace-overview/overview-section";

// The open tasks behind one member's workload counts (`ui.attention`,
// TASK-118, UI-07, journey 17). There is no read across projects, so it asks
// the scoped task list of each open project of the team, only when a member is
// opened. It holds what the reader may see; the rest of the count is named, and
// so is a project that could not be read. Reassigning stays on the task.

type Member = TeamWorkspace["workload"]["members"][number];

/** The statuses that `openTaskCount` counts. */
const OPEN_STATUSES = ["backlog", "ready", "in_progress", "in_review"] as const;
// lazy: one read per project, for at most the 20 latest; upgrade = a task read by team and assignee when teams have more.
const PROJECTS_MAX = 20;
const TASKS_MAX = 50;

function useMemberTasks(workspace: TeamWorkspace, userId: string) {
  const queryClient = useQueryClient();
  // As `useOwnRead`: tasks of an earlier visit wait until they are read again.
  const [openedAt] = useState(() => Date.now());
  const filters: TaskListFilters = { status: OPEN_STATUSES, assigneeUserId: userId };
  const projects = workspace.projects.slice(0, PROJECTS_MAX);
  return useQueries({
    queries: projects.map((project) => ({
      // Below the lists of the project, so a changed task refreshes it.
      queryKey: [...taskQueryKeys.projectLists(project.id), "open-of", userId],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const query = taskListQueryString(filters, { limit: TASKS_MAX });
        try {
          return await apiRequest(`/api/v1/projects/${encodeURIComponent(project.id)}/tasks${query}`, {
            schema: taskListResponseSchema,
            signal,
          });
        } catch (error) {
          if (!(error instanceof ApiError) || (error.status !== 403 && error.status !== 404)) throw error;
          // The project is out of reach now: its tasks go, and the workspace is read without it.
          void queryClient.invalidateQueries({ queryKey: coordinationQueryKeys.teamWorkspace(workspace.team.id) });
          return null;
        }
      },
    })),
    combine: (results) => {
      const reads = results.map((result) => ({ ...result, data: result.dataUpdatedAt >= openedAt ? result.data : undefined }));
      return {
        tasks: reads.flatMap((read, index) =>
          (read.data?.items ?? []).map((task) => ({ task, projectName: projects[index]!.name })),
        ),
        isLoading: reads.some((read) => read.data === undefined && !neverRead(read)),
        isFetching: reads.some((read) => read.isFetching),
        unread: reads.filter(neverRead).length,
        isStale: reads.some((read) => read.data !== undefined && readFailed(read)),
        isDenied: reads.some((read) => read.data === null),
        retry: () => {
          for (const read of reads) if (readFailed(read) || neverRead(read)) void read.refetch();
        },
      };
    },
  });
}

/** `isCountFresh`: the counts of the workspace are from a finished read, so the two may be compared. */
export function MemberWork({ workspace, member, isCountFresh }: { workspace: TeamWorkspace; member: Member; isCountFresh: boolean }) {
  const { tasks, isLoading, isFetching, unread, isStale, isDenied, retry } = useMemberTasks(workspace, member.user.id);
  const asked = Math.min(workspace.projects.length, PROJECTS_MAX);
  if (isLoading) {
    return (
      <DataState
        state="loading"
        label={`Loading the open tasks of ${member.user.name}…`}
        rows={2}
        className="py-0 [&_[data-slot=skeleton]]:animate-none"
      />
    );
  }
  if (unread > 0 && unread === asked) {
    return (
      <DataState state="error" title="These tasks could not be loaded." onRetry={retry} retrying={isFetching} className={FAILED_STATE_CLASS} />
    );
  }
  const elsewhere = isCountFresh && !isFetching && unread === 0 && !isStale && !isDenied ? member.openTaskCount - tasks.length : 0;
  return (
    <div data-slot="member-work" className="flex min-w-0 flex-col gap-2">
      {tasks.length === 0 ? null : (
        <ul aria-label={`Open tasks of ${member.user.name}`} className="flex flex-col">
          {tasks.map(({ task, projectName }) => (
            <li key={task.id} data-task-id={task.id} className="flex min-w-0 flex-col py-1">
              <Link
                to="/app/tasks/$taskId"
                params={{ taskId: task.id }}
                className="inline-flex min-h-11 items-center self-start rounded-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] whitespace-normal hover:text-brand hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-6"
              >
                {task.title}
              </Link>
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm whitespace-normal text-text-secondary">
                <TaskStatusLabel status={task.status} />
                {task.blocked ? <BlockedLabel /> : null}
                <DueDate dueDate={task.dueDate} status={task.status} today={workspace.today} />
                <span className="[overflow-wrap:anywhere]">{projectName}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {elsewhere > 0 ? (
        <p data-slot="member-work-elsewhere" className="text-sm whitespace-normal text-text-secondary">
          {elsewhere === 1 ? "1 open task is" : `${elsewhere} open tasks are`} not listed here, for example in a project of another team.
        </p>
      ) : null}
      {tasks.length === 0 && elsewhere <= 0 && unread === 0 && !isStale && !isDenied ? (
        <p className="text-sm whitespace-normal text-text-secondary">No open tasks in the projects of this team.</p>
      ) : null}
      {tasks.length === 0 && isDenied && unread === 0 ? (
        <p role="status" data-slot="member-work-refused" className="text-sm whitespace-normal text-text-secondary">
          You can no longer open the projects of these tasks.
        </p>
      ) : null}
      {unread > 0 ? (
        <StaleNotice onRetry={retry} retrying={isFetching}>
          {`The tasks of ${unread} of ${asked} projects could not be loaded, so this list is incomplete.`}
        </StaleNotice>
      ) : isStale ? (
        <StaleNotice onRetry={retry} retrying={isFetching}>
          Could not refresh. These tasks may be out of date.
        </StaleNotice>
      ) : null}
    </div>
  );
}
