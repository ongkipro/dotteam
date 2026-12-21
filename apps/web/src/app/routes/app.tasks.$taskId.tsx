import { createFileRoute } from "@tanstack/react-router";
import { TaskDetailPage } from "../features/task-detail/task-detail-page";
import { TaskDetailSheet, taskDetailSearchSchema } from "../features/task-detail/task-detail-sheet";

/**
 * `/app/tasks/$taskId`: UI-06 task detail (TASK-068). Like every list
 * screen, it also hosts `TaskDetailSheet` for `?task=<id>`, so the sheet
 * opens over the page it was opened from and closing it keeps the page.
 */
export const Route = createFileRoute("/app/tasks/$taskId")({
  validateSearch: taskDetailSearchSchema,
  component: TaskDetailRoute,
});

function TaskDetailRoute() {
  const { taskId } = Route.useParams();
  const { task } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <>
      <TaskDetailPage taskId={taskId} />
      <TaskDetailSheet taskId={task} onClose={() => void navigate({ search: {}, replace: true })} />
    </>
  );
}
