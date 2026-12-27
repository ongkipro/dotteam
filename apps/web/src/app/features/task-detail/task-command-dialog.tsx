import type { TaskDetail } from "@dotteam/shared/contracts/tasks";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  RESPONSIVE_DIALOG_FRAME,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "@/components/ui/responsive-dialog";
import { cn } from "@/lib/utils";
import type { ApiError } from "../../api/client";
import { useTask } from "../../api/tasks";
import { commandFailureOf, describeTaskChanges, type CommandFailure, type TaskChange } from "./task-detail-model";

// One UI-06 command dialog (`ui.task-detail`): every task write opens one,
// built on `ui/responsive-dialog` so only the body scrolls and title, errors
// and footer stay pinned. The dialog session holds one idempotency key, reused
// on every retry, plus the task as the dialog loaded it (its version is
// `expectedVersion`). A `409` reloads the task and lists what changed; the
// new version is then used. A `422 TRANSITION_REJECTED` gate shows inline.
// Nothing is applied before the API answers (no optimistic success); the
// caller's mutation stores the committed task.

/** 44 px touch targets below 768 px; 36 px from `md`. */
export const TOUCH_BUTTON = DIALOG_BUTTON;

/** Thrown by `run` after it showed its own message (e.g. on a form field); the dialog adds nothing. */
export class HandledCommandError extends Error {
  constructor() {
    super("handled");
    this.name = "HandledCommandError";
  }
}

export interface CommandSession {
  idempotencyKey: string;
  /** The task as this dialog last loaded it. */
  task: TaskDetail;
}

export interface TaskCommandDialogProps {
  task: TaskDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel: string;
  pendingLabel: string;
  destructive?: boolean;
  /** Local form check before sending; `false` keeps the dialog open without a request. */
  validate?: () => boolean;
  /** Runs the command; throws `ApiError` on refusal. */
  run: (session: CommandSession) => Promise<unknown>;
  /** Why the command cannot be sent for this task (form state or a fresh reload); `null` when it can. */
  blockedReason?: (task: TaskDetail) => string | null;
  /** Form fields; `failure` carries a field error of the last attempt. */
  children?: (state: { session: CommandSession; failure: CommandFailure | null; pending: boolean }) => ReactNode;
  /** Takes focus after the dialog closes (the trigger, or a stable fallback when it left). */
  returnFocus: () => void;
  /** Called after the API confirmed the command. */
  onCommitted?: () => void;
  /** Request fields whose errors the form fields show themselves; other field errors show below the form. */
  fieldNames?: readonly string[];
  /** Optional form-level error notice pinned beside the footer. */
  footerNotice?: ReactNode;
  /** `data-task-dialog` hook. */
  name: string;
}

export function TaskCommandDialog(props: TaskCommandDialogProps) {
  const { open, onOpenChange, title, description, returnFocus, name } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-task-dialog={name}
        // The footer Close and Escape close it; the kit's 16 px corner X is below the 24 px target floor.
        showCloseButton={false}
        className={RESPONSIVE_DIALOG_FRAME}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader className="text-start">
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : <DialogDescription className="sr-only">{title}</DialogDescription>}
        </DialogHeader>
        {/* Mounted only while open: each opening is a new dialog session. */}
        {open ? <CommandForm {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function CommandForm({
  task,
  onOpenChange,
  submitLabel,
  pendingLabel,
  destructive = false,
  run,
  blockedReason,
  children,
  onCommitted,
  fieldNames = [],
  footerNotice,
  validate,
}: TaskCommandDialogProps) {
  const [session, setSession] = useState<CommandSession>(() => ({
    idempotencyKey: crypto.randomUUID(),
    task,
  }));
  const taskQuery = useTask(task.id);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<CommandFailure | null>(null);
  const [changes, setChanges] = useState<TaskChange[] | null>(null);
  const blocked = blockedReason?.(session.task) ?? null;

  async function reloadAfterConflict() {
    const result = await taskQuery.refetch();
    if (result.data === undefined) {
      setFailure({ kind: "not-found" });
      return;
    }
    const fresh = result.data;
    setChanges(describeTaskChanges(session.task, fresh));
    setSession((current) => ({ ...current, task: fresh }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || blocked !== null) return;
    if (validate && !validate()) return;
    setPending(true);
    setFailure(null);
    try {
      await run(session);
    } catch (error) {
      if (error instanceof HandledCommandError) {
        setPending(false);
        return;
      }
      const next = commandFailureOf(error as ApiError);
      setFailure(next);
      if (next.kind === "conflict") {
        await reloadAfterConflict();
      }
      setPending(false);
      return;
    }
    setPending(false);
    onCommitted?.();
    onOpenChange(false);
  }

  const bodyContent = children?.({ session, failure, pending });
  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <ResponsiveDialogBody className="gap-4">{bodyContent}</ResponsiveDialogBody>
      <ResponsiveDialogPinned rule="mobile">
        {footerNotice}
        {failure?.kind === "conflict" ? (
          <div role="alert" data-task-conflict="" className="flex flex-col gap-2 rounded-md border border-border p-3">
            <p className="font-medium text-foreground">This task changed after you opened this dialog.</p>
            {changes === null ? (
              <p className="text-text-secondary">Reloading the task…</p>
            ) : changes.length === 0 ? (
              <p className="text-text-secondary">It has been reloaded. Check it, then confirm again.</p>
            ) : (
              <>
                <ul className="flex flex-col gap-1 text-sm">
                  {changes.map((change) => (
                    <li key={change.label} className="[overflow-wrap:anywhere]">
                      <span className="font-medium text-foreground">{change.label}:</span>{" "}
                      <span className="text-text-secondary">
                        {change.before} → {change.after}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-text-secondary">It has been reloaded. Check it, then confirm again.</p>
              </>
            )}
          </div>
        ) : null}
        {failure?.kind === "gate" ? (
          <p role="alert" data-task-gate="" className="rounded-md border border-border p-3 text-danger-text">
            {failure.message}
          </p>
        ) : null}
        {failure?.kind === "field" && !fieldNames.includes(failure.field) ? (
          <p role="alert" className="text-danger-text">
            {failure.message}
          </p>
        ) : null}
        {failure?.kind === "form" ? (
          <p role="alert" className="text-danger-text">
            {failure.message}
          </p>
        ) : null}
        {failure?.kind === "not-found" ? (
          <p role="alert" className="text-danger-text">
            This task is not available any more.
          </p>
        ) : null}
        {blocked !== null ? (
          <p data-task-blocked-reason="" className="text-text-secondary">
            {blocked}
          </p>
        ) : null}
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={TOUCH_BUTTON}>
              Close
            </Button>
          </DialogClose>
          <Button
            type="submit"
            variant={destructive ? "destructive" : "default"}
            className={cn(TOUCH_BUTTON)}
            disabled={pending || blocked !== null || failure?.kind === "not-found"}
          >
            {pending ? pendingLabel : submitLabel}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}
