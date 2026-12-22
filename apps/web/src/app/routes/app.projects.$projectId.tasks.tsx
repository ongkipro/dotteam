import { createFileRoute } from "@tanstack/react-router";
import { projectTasksSearchSchema, type ProjectTasksSearch } from "../features/project-tasks/project-tasks-search";
import { ProjectTasksPage } from "../features/project-tasks/project-tasks-page";
import { TaskDetailSheet } from "../features/task-detail/task-detail-sheet";

/**
 * `/app/projects/$projectId/tasks`: the project Tasks tab (TASK-072). The
 * view, the filters and the open task live in the validated URL search, so
 * they survive refresh and browser Back. Filter and view changes replace the
 * history entry; opening a task pushes `?task=<id>` (Back closes the sheet),
 * and closing it drops the parameter.
 */
export const Route = createFileRoute("/app/projects/$projectId/tasks")({
  validateSearch: projectTasksSearchSchema,
  component: ProjectTasksRoute,
});

function ProjectTasksRoute() {
  const { projectId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  function changeSearch(next: ProjectTasksSearch) {
    void navigate({ search: next, replace: true });
  }
  return (
    <>
      <ProjectTasksPage
        projectId={projectId}
        search={search}
        onSearchChange={changeSearch}
        onOpenTask={(taskId) => void navigate({ search: (current) => ({ ...current, task: taskId }) })}
      />
      <TaskDetailSheet
        taskId={search.task}
        onClose={() => void navigate({ search: (current) => ({ ...current, task: undefined }), replace: true })}
      />
    </>
  );
}
