import type { TaskActivityItem } from "@dotteam/shared/contracts/tasks";
import { DataState } from "@/components/data-state/data-state";
import { personName, taskStatusLabel } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { useTaskActivity } from "../../api/tasks";
import { formatWibInstant } from "../../lib/format";
import { TOUCH_BUTTON } from "./task-command-dialog";

// UI-06 activity (`ui.task-detail`): the task history, newest first, one
// page at a time (TASK-060 `GET /api/v1/tasks/:taskId/activity`).

const ACTIVITY_TEXT: Readonly<Record<TaskActivityItem["kind"], string>> = {
  created: "created the task",
  updated: "edited the task",
  assigned: "changed the assignee",
  status_changed: "changed the status",
  checklist_changed: "changed the checklist",
  evidence_added: "added evidence",
  evidence_withdrawn: "withdrew evidence",
  blocker_raised: "raised a blocker",
  blocker_updated: "updated a blocker",
  blocker_resolved: "resolved a blocker",
  dependency_added: "added a dependency",
  dependency_removed: "removed a dependency",
  dependency_override: "started the task despite an incomplete dependency",
  dependency_invalidated: "reopened the task after a predecessor was reopened",
};

function activityText(item: TaskActivityItem): string {
  if (item.kind === "status_changed" && item.fromStatus !== null && item.toStatus !== null) {
    return `moved the task from ${taskStatusLabel(item.fromStatus)} to ${taskStatusLabel(item.toStatus)}`;
  }
  return ACTIVITY_TEXT[item.kind];
}

export function TaskActivitySection({ taskId }: { taskId: string }) {
  const activity = useTaskActivity(taskId);
  const items = activity.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <section aria-labelledby={`${taskId}-activity`} data-task-section="activity" className="flex flex-col gap-3">
      <h2 id={`${taskId}-activity`} className="text-base font-semibold text-foreground">
        Activity
      </h2>
      {activity.isPending ? (
        <DataState state="loading" label="Loading activity…" rows={3} className="py-1 [&_[data-slot=skeleton]]:animate-none" />
      ) : activity.isError && items.length === 0 ? (
        <DataState
          state="error"
          title="Activity could not be loaded."
          onRetry={() => void activity.refetch()}
          retrying={activity.isFetching}
          className="py-1"
        />
      ) : items.length === 0 ? (
        <p className="text-sm text-text-secondary">No activity yet.</p>
      ) : (
        <>
          <ol data-activity-list="" className="flex flex-col gap-3">
            {items.map((item) => (
              <li key={item.id} data-activity-kind={item.kind} className="flex flex-col gap-0.5 text-sm">
                <span className="[overflow-wrap:anywhere]">
                  <span className="font-medium text-foreground">{personName(item.actor.name)}</span>{" "}
                  <span className="text-text-secondary">{activityText(item)}</span>
                </span>
                {item.reason !== null && item.reason !== "" ? (
                  <span className="text-foreground [overflow-wrap:anywhere]">Reason: {item.reason}</span>
                ) : null}
                <time dateTime={item.createdAt} className="text-xs text-text-secondary tabular-nums">
                  {formatWibInstant(item.createdAt)}
                </time>
              </li>
            ))}
          </ol>
          {activity.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              className={`${TOUCH_BUTTON} self-start`}
              disabled={activity.isFetchingNextPage}
              onClick={() => void activity.fetchNextPage()}
            >
              {activity.isFetchingNextPage ? "Loading…" : "Show older activity"}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
