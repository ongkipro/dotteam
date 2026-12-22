import { createFileRoute } from "@tanstack/react-router";
import { myWorkSearchSchema } from "../features/my-work/my-work-definitions";
import { MyWorkPage } from "../features/my-work/my-work-page";

/**
 * `/app/work`: UI-05 My Work with the daily check-in (TASK-071). `?task=<id>`
 * opens `TaskDetailSheet` over the list; opening pushes a history entry (Back
 * closes the drawer), closing replaces it, and neither resets the scroll.
 */
export const Route = createFileRoute("/app/work")({
  validateSearch: myWorkSearchSchema,
  component: MyWorkRoute,
});

function MyWorkRoute() {
  const { task } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <MyWorkPage
      openTaskId={task}
      onOpenTask={(taskId) => void navigate({ search: { task: taskId }, resetScroll: false })}
      onCloseTask={() => void navigate({ search: {}, replace: true, resetScroll: false })}
    />
  );
}
