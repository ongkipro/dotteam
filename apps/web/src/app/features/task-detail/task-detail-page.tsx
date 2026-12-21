import { cn } from "@/lib/utils";
import { TaskDetail } from "./task-detail";

// `/app/tasks/$taskId` (`ui.task-detail`, TASK-068): the full-page UI-06
// task detail, the deep link of `TaskDetailSheet`. The page owns `<main>`
// with the route id as its test hook; `TaskDetail` renders the content.

export const TASK_ROUTE_ID = "/app/tasks/$taskId";

export function TaskDetailPage({ taskId }: { taskId: string }) {
  return (
    <main data-route-id={TASK_ROUTE_ID} className="flex flex-col bg-background px-4 py-6 md:px-6">
      <div className="flex w-full max-w-3xl flex-col">
        <TaskDetail
          taskId={taskId}
          presentation="page"
          renderTitle={(title, { visuallyHidden }) => (
            <h1
              className={cn(
                "text-xl leading-7 font-semibold text-foreground [overflow-wrap:anywhere] md:text-2xl md:leading-8",
                visuallyHidden && "sr-only",
              )}
            >
              {title}
            </h1>
          )}
        />
      </div>
    </main>
  );
}
