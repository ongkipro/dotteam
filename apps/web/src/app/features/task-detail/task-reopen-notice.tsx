import { TASK_REOPEN_MAX_SUCCESSORS, type TaskDetail } from "@dotteam/shared/contracts/tasks";
import { useEffect } from "react";
import { useProjectMilestones } from "../../api/milestones";
import { useProjectDependencies } from "../../api/tasks";
import { reopenInvalidation } from "./task-detail-model";

// The Reopen notice of UI-06 (`ui.task-detail`, TASK-091, `B03-L2-06`,
// `B03-L2-06a`): before a `Done` task is reopened, the dialog names the
// dependent `done`/`in_review` tasks that move back to In progress with it and
// the verified milestones (required links only) that return to Active,
// computed from the project's dependency links and milestones. The API
// decides again when the reopen is sent; a refusal shows in the dialog.

/** Every dependency link of the project, all pages followed. */
function useAllProjectDependencies(projectId: string) {
  // lazy: follows every page of the project dependency list (fine for the seed's scale); upgrade = a reopen preview read in the API.
  const dependencies = useProjectDependencies(projectId);
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = dependencies;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);
  return dependencies;
}

export function ReopenImpactNotice({ task }: { task: TaskDetail }) {
  const dependencies = useAllProjectDependencies(task.projectId);
  const milestones = useProjectMilestones(task.projectId);
  const links = dependencies.data?.pages.flatMap((page) => page.items);
  const loading = (dependencies.isPending || dependencies.hasNextPage) && !dependencies.isError;
  const failed = dependencies.isError || (milestones.isError && milestones.data === undefined);

  if (loading || (milestones.isPending && !milestones.isError)) {
    return (
      <p role="status" data-reopen-notice="loading" className="text-sm text-text-secondary">
        Checking dependent tasks and milestones…
      </p>
    );
  }
  if (failed || links === undefined) {
    return (
      <p role="note" data-reopen-notice="unknown" className="rounded-md border border-border p-3 text-sm text-foreground">
        Dependent tasks and milestones could not be checked. Reopening still moves every done or in-review task that waits
        on this one back to In progress, and returns a verified milestone that requires them to Active.
      </p>
    );
  }
  const impact = reopenInvalidation(task.id, links, milestones.data?.milestones ?? []);
  if (impact.tooMany) {
    return (
      <p role="note" data-reopen-notice="too-many" className="rounded-md border border-border p-3 text-sm text-danger-text">
        More than {TASK_REOPEN_MAX_SUCCESSORS} dependent tasks would move back to In progress, so this reopen will be
        refused. Reopen a later task in the chain first.
      </p>
    );
  }
  if (impact.successors.length === 0 && impact.milestones.length === 0) {
    return (
      <p data-reopen-notice="none" className="text-sm text-text-secondary">
        No dependent task or verified milestone changes with this reopen.
      </p>
    );
  }
  return (
    <div role="note" data-reopen-notice="impact" className="flex flex-col gap-2 rounded-md border border-border p-3 text-sm">
      {impact.successors.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium text-foreground">These dependent tasks move back to In progress (evidence is kept):</p>
          <ul data-reopen-successors="" className="flex list-disc flex-col gap-0.5 ps-5">
            {impact.successors.map((successor) => (
              <li key={successor.id} data-reopen-successor={successor.id} className="[overflow-wrap:anywhere]">
                {successor.title}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {impact.milestones.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium text-foreground">These verified milestones return to Active:</p>
          <ul data-reopen-milestones="" className="flex list-disc flex-col gap-0.5 ps-5">
            {impact.milestones.map((milestone) => (
              <li key={milestone.id} data-reopen-milestone={milestone.id} className="[overflow-wrap:anywhere]">
                {milestone.name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
