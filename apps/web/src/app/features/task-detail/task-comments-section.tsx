import {
  COMMENT_ASSIGNMENT_REJECTION_REASONS,
  type CommentThread as CommentThreadRecord,
} from "@dotteam/shared/contracts/comments";
import type { TaskDetail } from "@dotteam/shared/contracts/tasks";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  AssignCommentDialog,
  type AssignCommentDialogCopy,
  type AssignCommentFailure,
  type AssignCommentSubmission,
} from "@/components/coordination/assign-comment-dialog";
import { AssignedCommentBar } from "@/components/coordination/assigned-comment-bar";
import type { AssignedCommentThread, CommentAssignmentAction } from "@/components/coordination/logic/assigned-comment";
import { CommentThread } from "@/components/execution/comment-thread";
import { personName } from "@/components/execution/logic/task-labels";
import { PersonPicker } from "@/components/execution/person-picker";
import { ApiError } from "../../api/client";
import {
  commentQueryKeys,
  useAssignComment,
  useCommentAssignmentTransition,
  type CommentParentRef,
} from "../../api/comments";
import { UNAVAILABLE_MESSAGE } from "./task-detail-model";

// UI-06 comments with assigned comments (`ui.task-detail`, TASK-091,
// `B03-L1-07`, `B03-L2-10`): the kit `CommentThread` (append-only, TASK-073)
// with the kit `AssignedCommentBar` under each top-level comment through its
// `renderThreadFooter` slot. The bar offers exactly the server's
// `allowedActions`; this screen runs the writes. Assign opens an assignee
// dialog and Reopen a reason dialog, both the kit's `AssignCommentDialog`
// (TASK-099; one `Idempotency-Key` per opening, reused on retry); Acknowledge and Resolve send at once with a fresh key per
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

/** The task screen's dialog words (TASK-091). */
const DIALOG_COPY: AssignCommentDialogCopy = {
  assignTitle: "Assign comment",
  assignDescription: "The assignee is asked to answer this comment. Assigning it never changes the task.",
  reopenTitle: "Reopen this assignment?",
  reopenDescription: "The assignee is asked to answer again. Give the reason they will see; the task does not change.",
  assigneeRequired: "Choose who should answer this comment.",
  reasonRequired: "Enter why the comment needs an answer again.",
  assigneeChoice: (name) => (name === null ? "Nobody chosen yet." : `Chosen: ${name}`),
};

export function TaskCommentsSection({ task }: { task: TaskDetail }) {
  const parent: CommentParentRef = { kind: "task", taskId: task.id };
  const queryClient = useQueryClient();
  const assign = useAssignComment(parent);
  const transition = useCommentAssignmentTransition(parent);
  const [dialog, setDialog] = useState<AssignmentDialog>(null);
  /** The last dialog opened; kept mounted while it closes. */
  const [lastDialog, setLastDialog] = useState<Exclude<AssignmentDialog, null> | null>(null);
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

  async function submitDialog(submission: AssignCommentSubmission): Promise<AssignCommentFailure | null> {
    try {
      if (submission.kind === "assign") {
        await assign.mutateAsync({
          commentId: submission.commentId,
          idempotencyKey: submission.idempotencyKey,
          input: { assigneeUserId: submission.assigneeUserId },
        });
      } else {
        await transition.mutateAsync({
          commentId: submission.commentId,
          action: "reopen",
          idempotencyKey: submission.idempotencyKey,
          input: { expectedVersion: submission.expectedVersion, reason: submission.reason },
        });
      }
      return null;
    } catch (error) {
      const field = submission.kind === "assign" ? "assigneeUserId" : "reason";
      const fieldMessage = error instanceof ApiError && error.code === "VALIDATION_FAILED" ? error.fieldErrors[field]?.[0] : undefined;
      if (fieldMessage !== undefined) return { kind: "field", message: fieldMessage };
      await reloadThreads();
      let expectedVersion: number | undefined;
      if (submission.kind === "reopen" && isConflict(error)) {
        const threads = queryClient.getQueryData<{ pages: { items: CommentThreadRecord[] }[] }>(commentQueryKeys.list(parent));
        expectedVersion = threads?.pages.flatMap((page) => page.items).find((item) => item.id === submission.commentId)
          ?.assignment?.version;
      }
      return { kind: "message", message: assignmentErrorMessage(error), expectedVersion };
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
        <AssignCommentDialog
          thread={lastDialog.thread}
          kind={dialog?.kind ?? null}
          copy={DIALOG_COPY}
          dataAttributes={(kind) => ({ "data-task-dialog": kind === "assign" ? "assign-comment" : "reopen-comment" })}
          renderAssigneePicker={({ disabled, selected, onSelect }) => (
            <PersonPicker
              projectId={task.projectId}
              label="Assignee"
              placeholder="Search project people"
              disabled={disabled}
              excludeIds={selected === null ? [] : [selected.id]}
              onSelect={onSelect}
            />
          )}
          submit={submitDialog}
          onCommitted={(kind, assignee) =>
            toast.success(
              kind === "assign" && assignee !== null
                ? `Comment assigned to ${personName(assignee.name)}.`
                : "Assignment reopened.",
            )
          }
          onClose={() => setDialog(null)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus(lastDialog.thread.id);
          }}
        />
      ) : null}
    </section>
  );
}
