import {
  COMMENT_ASSIGNMENT_REJECTION_REASONS,
  COMMENT_REOPEN_REASON_MAX_LENGTH,
  type CommentThread as CommentThreadRecord,
} from "@dotteam/shared/contracts/comments";
import type { TaskDetail, TaskPerson } from "@dotteam/shared/contracts/tasks";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { AssignedCommentBar } from "@/components/coordination/assigned-comment-bar";
import type { AssignedCommentThread, CommentAssignmentAction } from "@/components/coordination/logic/assigned-comment";
import { CommentThread } from "@/components/execution/comment-thread";
import { personName } from "@/components/execution/logic/task-labels";
import { PersonPicker } from "@/components/execution/person-picker";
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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "../../api/client";
import {
  commentQueryKeys,
  useAssignComment,
  useCommentAssignmentTransition,
  type CommentParentRef,
} from "../../api/comments";
import { FULL_SCREEN_BELOW_MD, TOUCH_BUTTON } from "./task-command-dialog";
import { UNAVAILABLE_MESSAGE } from "./task-detail-model";

// UI-06 comments with assigned comments (`ui.task-detail`, TASK-091,
// `B03-L1-07`, `B03-L2-10`): the kit `CommentThread` (append-only, TASK-073)
// with the kit `AssignedCommentBar` under each top-level comment through its
// `renderThreadFooter` slot. The bar offers exactly the server's
// `allowedActions`; this screen runs the writes. Assign opens an assignee
// dialog and Reopen a reason dialog (one `Idempotency-Key` per opening,
// reused on retry); Acknowledge and Resolve send at once with a fresh key per
// click. A stale version (`409`) reloads the threads and says so; nothing
// changes on screen before the API answers. An assignment never changes the
// task. The section's `h3` sits under the Activity `h2`.

type AssignmentDialog = { kind: "assign" | "reopen"; thread: AssignedCommentThread } | null;

/** The thread's inline write error under its bar. */
interface ThreadError {
  threadId: string;
  message: string;
}

const CONFLICT_MESSAGE = "This assignment changed after you opened it. The comments have been reloaded: check it, then try again.";

function isConflict(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "VERSION_CONFLICT" || error.code === "IDEMPOTENCY_CONFLICT");
}

/** A refused assignment write in words; field errors are shown by the dialog that owns the field. */
function assignmentErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return UNAVAILABLE_MESSAGE;
  if (isConflict(error)) return CONFLICT_MESSAGE;
  switch (error.code) {
    case "TRANSITION_REJECTED":
      if (error.reason === COMMENT_ASSIGNMENT_REJECTION_REASONS.alreadyAssigned) {
        return "This comment was assigned meanwhile. The comments have been reloaded.";
      }
      if (error.reason === COMMENT_ASSIGNMENT_REJECTION_REASONS.projectClosed) {
        return "The project is closed, so its comments cannot be assigned or changed.";
      }
      if (error.reason === COMMENT_ASSIGNMENT_REJECTION_REASONS.invalidStatus) {
        return "This assignment already moved on. The comments have been reloaded.";
      }
      return error.message;
    case "VALIDATION_FAILED":
      return Object.values(error.fieldErrors).flat()[0] ?? error.message;
    case "FORBIDDEN":
      return "You can no longer do this on this comment. The comments have been reloaded.";
    case "NOT_FOUND":
      return "This comment is not available any more.";
    default:
      return UNAVAILABLE_MESSAGE;
  }
}

export function TaskCommentsSection({ task }: { task: TaskDetail }) {
  const parent: CommentParentRef = { kind: "task", taskId: task.id };
  const queryClient = useQueryClient();
  const transition = useCommentAssignmentTransition(parent);
  const [dialog, setDialog] = useState<AssignmentDialog>(null);
  /** The last dialog opened; kept mounted while it closes. */
  const [lastDialog, setLastDialog] = useState<Exclude<AssignmentDialog, null> | null>(null);
  /** Increments on each opening: a fresh form and a fresh idempotency key. */
  const [dialogSession, setDialogSession] = useState(0);
  const [pending, setPending] = useState<{ threadId: string; action: CommentAssignmentAction } | null>(null);
  const [threadError, setThreadError] = useState<ThreadError | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = `${task.id}-comments`;

  const reloadThreads = () => queryClient.invalidateQueries({ queryKey: commentQueryKeys.list(parent) });

  /** Focus back to the control that acted, else the thread's first remaining action, else the heading. */
  function restoreFocus(threadId: string) {
    requestAnimationFrame(() => {
      const trigger = triggerRef.current;
      if (trigger?.isConnected) {
        trigger.focus();
        return;
      }
      const next = document.querySelector<HTMLElement>(`[data-comment-assignment="${CSS.escape(threadId)}"] button`);
      (next ?? headingRef.current)?.focus();
    });
  }

  async function sendNow(action: "acknowledge" | "resolve", thread: AssignedCommentThread) {
    if (thread.assignment === null) return;
    setPending({ threadId: thread.id, action });
    setThreadError(null);
    try {
      await transition.mutateAsync({
        commentId: thread.id,
        action,
        idempotencyKey: crypto.randomUUID(),
        input: { expectedVersion: thread.assignment.version },
      });
      toast.success(action === "acknowledge" ? "Assignment acknowledged." : "Assignment resolved.");
    } catch (error) {
      await reloadThreads();
      setThreadError({ threadId: thread.id, message: assignmentErrorMessage(error) });
    } finally {
      setPending(null);
      restoreFocus(thread.id);
    }
  }

  function onAction(action: CommentAssignmentAction, thread: AssignedCommentThread) {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (action === "acknowledge" || action === "resolve") {
      void sendNow(action, thread);
      return;
    }
    setThreadError(null);
    const next = { kind: action, thread } as const;
    setDialogSession((session) => session + 1);
    setLastDialog(next);
    setDialog(next);
  }

  const renderThreadFooter = (thread: CommentThreadRecord): ReactNode => (
    <div data-comment-assignment={thread.id} className="flex min-w-0 flex-col gap-1">
      <AssignedCommentBar
        thread={thread}
        onAction={onAction}
        pendingAction={pending?.threadId === thread.id ? pending.action : null}
      />
      {threadError?.threadId === thread.id ? (
        <p role="alert" data-comment-assignment-error="" className="text-sm text-danger-text [overflow-wrap:anywhere]">
          {threadError.message}
        </p>
      ) : null}
    </div>
  );

  return (
    <section aria-labelledby={headingId} data-task-section="comments" className="flex flex-col gap-3">
      <h3 id={headingId} ref={headingRef} tabIndex={-1} className="text-base font-semibold text-foreground outline-none">
        Comments
      </h3>
      {/* Every member who sees the task may comment (TASK-062); comments have no edit or delete. */}
      <CommentThread parent={parent} projectId={task.projectId} renderThreadFooter={renderThreadFooter} />
      {lastDialog !== null ? (
        <Dialog
          open={dialog !== null}
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
        >
          <DialogContent
            data-task-dialog={lastDialog.kind === "assign" ? "assign-comment" : "reopen-comment"}
            // The footer Close and Escape close it; the kit's 16 px corner X is below the 24 px target floor.
            showCloseButton={false}
            className={FULL_SCREEN_BELOW_MD}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              restoreFocus(lastDialog.thread.id);
            }}
          >
            {lastDialog.kind === "assign" ? (
              <AssignCommentForm
                key={`assign-${dialogSession}`}
                parent={parent}
                projectId={task.projectId}
                thread={lastDialog.thread}
                open={dialog !== null}
                reloadThreads={reloadThreads}
                onDone={() => setDialog(null)}
              />
            ) : (
              <ReopenAssignmentForm
                key={`reopen-${dialogSession}`}
                parent={parent}
                thread={lastDialog.thread}
                open={dialog !== null}
                reloadThreads={reloadThreads}
                onDone={() => setDialog(null)}
              />
            )}
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}

function DialogFooterButtons({ submitLabel, pendingLabel, pending }: { submitLabel: string; pendingLabel: string; pending: boolean }) {
  return (
    <DialogFooter className="gap-2">
      <DialogClose asChild>
        <Button type="button" variant="outline" className={TOUCH_BUTTON}>
          Close
        </Button>
      </DialogClose>
      <Button type="submit" className={TOUCH_BUTTON} disabled={pending}>
        {pending ? pendingLabel : submitLabel}
      </Button>
    </DialogFooter>
  );
}

function AssignCommentForm({
  parent,
  projectId,
  thread,
  open,
  reloadThreads,
  onDone,
}: {
  parent: CommentParentRef;
  projectId: string;
  thread: AssignedCommentThread;
  open: boolean;
  reloadThreads: () => Promise<void>;
  onDone: () => void;
}) {
  const assign = useAssignComment(parent);
  // One key per opening of this dialog, reused on every retry of it.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [assignee, setAssignee] = useState<TaskPerson | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const errorId = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (assign.isPending) return;
    if (assignee === null) {
      setFieldError("Choose who should answer this comment.");
      return;
    }
    setFieldError(null);
    setFormError(null);
    try {
      await assign.mutateAsync({ commentId: thread.id, idempotencyKey, input: { assigneeUserId: assignee.id } });
    } catch (error) {
      if (error instanceof ApiError && error.code === "VALIDATION_FAILED" && error.fieldErrors.assigneeUserId?.[0]) {
        setFieldError(error.fieldErrors.assigneeUserId[0]);
        return;
      }
      await reloadThreads();
      setFormError(assignmentErrorMessage(error));
      return;
    }
    toast.success(`Comment assigned to ${personName(assignee.name)}.`);
    onDone();
  }

  return (
    <>
      <DialogHeader className="text-start">
        <DialogTitle>Assign comment</DialogTitle>
        <DialogDescription>
          The assignee is asked to answer this comment. Assigning it never changes the task.
        </DialogDescription>
      </DialogHeader>
      {open ? (
        <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <PersonPicker
              projectId={projectId}
              label="Assignee"
              placeholder="Search project people"
              disabled={assign.isPending}
              excludeIds={assignee === null ? [] : [assignee.id]}
              onSelect={(person) => {
                setAssignee(person);
                setFieldError(null);
              }}
            />
            <p data-comment-assignee-choice="" aria-live="polite" className="text-sm text-text-secondary">
              {assignee === null ? "Nobody chosen yet." : `Chosen: ${personName(assignee.name)}`}
            </p>
            {fieldError !== null ? (
              <p id={errorId} className="text-sm text-danger-text">
                {fieldError}
              </p>
            ) : null}
          </div>
          {formError !== null ? (
            <p role="alert" data-comment-assignment-error="" className="text-sm text-danger-text">
              {formError}
            </p>
          ) : null}
          <DialogFooterButtons submitLabel="Assign" pendingLabel="Assigning…" pending={assign.isPending} />
        </form>
      ) : null}
    </>
  );
}

function ReopenAssignmentForm({
  parent,
  thread,
  open,
  reloadThreads,
  onDone,
}: {
  parent: CommentParentRef;
  thread: AssignedCommentThread;
  open: boolean;
  reloadThreads: () => Promise<void>;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const transition = useCommentAssignmentTransition(parent);
  // One key per opening of this dialog, reused on every retry of it.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  /** The assignment version this dialog sends; it follows the reloaded thread after a `409`. */
  const [expectedVersion, setExpectedVersion] = useState(thread.assignment?.version ?? 1);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const reasonId = useId();
  const reasonErrorId = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (transition.isPending) return;
    if (reason.trim() === "") {
      setReasonError("Enter why the comment needs an answer again.");
      return;
    }
    setReasonError(null);
    setFormError(null);
    try {
      await transition.mutateAsync({
        commentId: thread.id,
        action: "reopen",
        idempotencyKey,
        input: { expectedVersion, reason: reason.trim() },
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === "VALIDATION_FAILED" && error.fieldErrors.reason?.[0]) {
        setReasonError(error.fieldErrors.reason[0]);
        return;
      }
      await reloadThreads();
      if (isConflict(error)) {
        const threads = queryClient.getQueryData<{ pages: { items: CommentThreadRecord[] }[] }>(commentQueryKeys.list(parent));
        const fresh = threads?.pages.flatMap((page) => page.items).find((item) => item.id === thread.id);
        if (fresh?.assignment) setExpectedVersion(fresh.assignment.version);
      }
      setFormError(assignmentErrorMessage(error));
      return;
    }
    toast.success("Assignment reopened.");
    onDone();
  }

  return (
    <>
      <DialogHeader className="text-start">
        <DialogTitle>Reopen this assignment?</DialogTitle>
        <DialogDescription>
          The assignee is asked to answer again. Give the reason they will see; the task does not change.
        </DialogDescription>
      </DialogHeader>
      {open ? (
        <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>Reason</Label>
            <Textarea
              id={reasonId}
              value={reason}
              maxLength={COMMENT_REOPEN_REASON_MAX_LENGTH}
              disabled={transition.isPending}
              aria-invalid={reasonError !== null || undefined}
              aria-describedby={reasonError !== null ? reasonErrorId : undefined}
              onChange={(event) => {
                setReason(event.target.value);
                if (reasonError !== null) setReasonError(null);
              }}
              className="min-h-24"
            />
            {reasonError !== null ? (
              <p id={reasonErrorId} className="text-sm text-danger-text">
                {reasonError}
              </p>
            ) : null}
          </div>
          {formError !== null ? (
            <p role="alert" data-comment-assignment-error="" className="text-sm text-danger-text">
              {formError}
            </p>
          ) : null}
          <DialogFooterButtons submitLabel="Reopen" pendingLabel="Reopening…" pending={transition.isPending} />
        </form>
      ) : null}
    </>
  );
}
