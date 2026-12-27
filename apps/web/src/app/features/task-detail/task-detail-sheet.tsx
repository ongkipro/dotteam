import { TASK_ID_MAX_LENGTH } from "@dotteam/shared/contracts/tasks";
import { useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { TaskDetail } from "./task-detail";

// `TaskDetailSheet` (`ui.task-detail`, TASK-068): the same `TaskDetail` as
// `/app/tasks/$taskId`, in a right `Sheet` from 768 px and full screen below
// (docs/spec/03 §Drawer/dialog). A list screen opens it with `?task=<id>`
// (`taskDetailSearchSchema` in its `validateSearch`) and closes it by
// dropping the parameter, so the list, its filters and its scroll stay. On
// close, focus returns to the control that was focused when it opened (the
// row or card link), or Radix's default when that control is gone.

/** `?task=<id>` of a screen that hosts `TaskDetailSheet`; an invalid value means "closed". */
export const taskDetailSearchSchema = z.object({
  task: z.string().min(1).max(TASK_ID_MAX_LENGTH).optional().catch(undefined),
});
export type TaskDetailSearch = z.infer<typeof taskDetailSearchSchema>;

export function TaskDetailSheet({
  taskId,
  onClose,
}: {
  /** The `?task=` value; `undefined` closes the sheet. */
  taskId: string | undefined;
  /** Drops `?task=` from the URL (Escape, the close button, the overlay). */
  onClose: () => void;
}) {
  const open = taskId !== undefined;
  // The task stays rendered while the sheet animates closed.
  const [shownTaskId, setShownTaskId] = useState(taskId);
  if (taskId !== undefined && taskId !== shownTaskId) {
    setShownTaskId(taskId);
  }
  const opener = useRef<HTMLElement | null>(null);

  // Layout effects run before the sheet's focus scope moves focus inside it,
  // so this still sees the control that opened the sheet.
  useLayoutEffect(() => {
    if (open && opener.current === null) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    }
  }, [open]);

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      {shownTaskId !== undefined ? (
        <SheetContent
          side="right"
          data-task-detail-sheet=""
          onCloseAutoFocus={(event) => {
            const target = opener.current;
            opener.current = null;
            if (target?.isConnected) {
              event.preventDefault();
              target.focus();
            }
          }}
          className={cn(
            "w-full gap-0 border-0 sm:max-w-full md:max-w-xl md:border-s lg:max-w-2xl",
            "[&>button:last-child]:inset-e-2 [&>button:last-child]:top-3 [&>button:last-child]:rounded-md [&>button:last-child]:p-3.5 md:[&>button:last-child]:p-2.5",
          )}
        >
          <SheetDescription className="sr-only">Task detail</SheetDescription>
          {/* `isolate` keeps the pinned heading below the close button; the scroll padding keeps a focused control clear of it. */}
          <div data-task-sheet-scroll="" className="isolate flex min-h-0 flex-1 scroll-pt-44 flex-col overflow-y-auto px-4 pt-4 pb-8 md:px-6">
            <TaskDetail
              taskId={shownTaskId}
              presentation="sheet"
              renderTitle={(title, { visuallyHidden }) => (
                <SheetTitle
                  className={cn(
                    "line-clamp-3 pe-12 text-lg leading-7 font-semibold text-foreground [overflow-wrap:anywhere]",
                    visuallyHidden && "sr-only",
                  )}
                >
                  {title}
                </SheetTitle>
              )}
            />
          </div>
        </SheetContent>
      ) : null}
    </Sheet>
  );
}
