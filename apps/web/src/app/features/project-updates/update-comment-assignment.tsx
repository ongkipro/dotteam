import {
  COMMENT_ASSIGNMENT_REJECTION_REASONS,
  type CommentThread,
} from "@dotteam/shared/contracts/comments";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  AssignCommentDialog,
  type AssignCommentDialogCopy,
  type AssignCommentDialogKind,
  type AssignCommentFailure,
  type AssignCommentSubmission,
} from "@/components/coordination/assign-comment-dialog";
import { AssignedCommentBar } from "@/components/coordination/assigned-comment-bar";
import type { CommentAssignmentAction } from "@/components/coordination/logic/assigned-comment";
import { PersonPicker } from "@/components/execution/person-picker";
import { ApiError } from "../../api/client";
import {
  commentQueryKeys,
  useAssignComment,
  useCommentAssignmentTransition,
  type CommentParentRef,
} from "../../api/comments";

// Assigned comment on a posted update (`ui.project-updates`, TASK-093,
// `B03-L2-10`): the kit's `AssignedCommentBar` under each top-level comment
// (through `CommentThread`'s `renderThreadFooter`), with the writes this
// screen owns. Assign opens a dialog with the project people picker; Reopen
// opens a dialog asking for the reason; Acknowledge and Resolve send at once.
// Both run in the kit's `AssignCommentDialog` (TASK-099): every dialog
// opening is one session with one Idempotency-Key, reused on every retry of
// it; the version shown is `expectedVersion`. A `409` reloads
// the threads and says so. The bar offers only the server's `allowedActions`.
// An assignment never changes the update or the comment.

/** One key per direct action (the dialog keeps its own per opening); the Worker accepts `[A-Za-z0-9._:-]{1,128}`. */
function newIdempotencyKey(action: CommentAssignmentAction): string {
  return `web-comment-${action}:${crypto.randomUUID()}`;
}

type Failure = { kind: "conflict" } | { kind: "field"; message: string } | { kind: "message"; message: string };

const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  [COMMENT_ASSIGNMENT_REJECTION_REASONS.alreadyAssigned]: "This comment was assigned meanwhile. It has been reloaded.",
  [COMMENT_ASSIGNMENT_REJECTION_REASONS.invalidStatus]: "This assignment's status no longer allows this. It has been reloaded.",
  [COMMENT_ASSIGNMENT_REJECTION_REASONS.projectClosed]: "The project is completed or canceled, so comments cannot be assigned.",
  [COMMENT_ASSIGNMENT_REJECTION_REASONS.draftUpdate]: "Comments on a draft update cannot be assigned.",
  [COMMENT_ASSIGNMENT_REJECTION_REASONS.reply]: "Only a top-level comment can be assigned.",
};

function failureOf(error: unknown, field: "assigneeUserId" | "reason"): Failure {
  if (!(error instanceof ApiError)) {
    return { kind: "message", message: "Check your connection, then try again." };
  }
  switch (error.code) {
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "conflict" };
    case "TRANSITION_REJECTED":
      return { kind: "message", message: (error.reason ? REJECTION_MESSAGES[error.reason] : undefined) ?? error.message };
    case "VALIDATION_FAILED": {
      const message = error.fieldErrors[field]?.[0];
      return message !== undefined ? { kind: "field", message } : { kind: "message", message: error.message };
    }
    case "FORBIDDEN":
      return { kind: "message", message: "You can no longer do this on this comment. It has been reloaded." };
    case "NOT_FOUND":
      return { kind: "message", message: "This comment is not available any more." };
    default:
      return { kind: "message", message: "The service is temporarily unavailable. Try again shortly." };
  }
}

const DONE_TEXT: Readonly<Record<CommentAssignmentAction, string>> = {
  assign: "Comment assigned.",
  acknowledge: "Assignment acknowledged.",
  resolve: "Assignment resolved.",
  reopen: "Assignment reopened.",
};

/** The update screen's dialog words (TASK-093). */
const DIALOG_COPY: AssignCommentDialogCopy = {
  assignTitle: "Assign comment",
  assignDescription:
    "Choose a project member to follow up on this comment. The comment and the update stay as they are.",
  reopenTitle: "Reopen assignment",
  reopenDescription: "Say why this needs another look. The comment and the update stay as they are.",
  assigneeRequired: "Choose who to assign.",
  reasonRequired: "Enter a reason.",
  assigneeChoice: (name) => (name === null ? "No one chosen yet." : `Assign to ${name}`),
};

export function UpdateCommentAssignment({ thread, updateId, projectId }: {
  thread: CommentThread;
  updateId: string;
  projectId: string;
}) {
  const parent: CommentParentRef = { kind: "update", updateId };
  const queryClient = useQueryClient();
  const assign = useAssignComment(parent);
  const transition = useCommentAssignmentTransition(parent);
  const [dialog, setDialog] = useState<AssignCommentDialogKind | null>(null);
  const [pending, setPending] = useState<CommentAssignmentAction | null>(null);
  const [notice, setNotice] = useState<{ alert: boolean; text: string } | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (notice !== null) noticeRef.current?.focus();
  }, [notice]);

  async function reload() {
    await queryClient.invalidateQueries({ queryKey: commentQueryKeys.list(parent) });
  }

  /** This thread as the reload left it in the cache. */
  function reloadedThread(): CommentThread | undefined {
    const threads = queryClient.getQueryData<{ pages: { items: CommentThread[] }[] }>(commentQueryKeys.list(parent));
    return threads?.pages.flatMap((page) => page.items).find((item) => item.id === thread.id);
  }

  function announce(text: string, alert: boolean) {
    // Focus moves to the notice in the effect after commit.
    setNotice({ alert, text });
  }

  async function runDirect(action: "acknowledge" | "resolve") {
    const assignment = thread.assignment;
    if (assignment === null) return;
    setPending(action);
    setNotice(null);
    try {
      await transition.mutateAsync({
        commentId: thread.id,
        action,
        input: { expectedVersion: assignment.version },
        idempotencyKey: newIdempotencyKey(action),
      });
      announce(DONE_TEXT[action], false);
    } catch (error) {
      const failure = failureOf(error, "reason");
      await reload();
      announce(
        failure.kind === "conflict"
          ? "This assignment changed elsewhere. The latest version is shown; check it, then try again."
          : failure.message,
        true,
      );
    } finally {
      setPending(null);
    }
  }

  async function submitDialog(submission: AssignCommentSubmission): Promise<AssignCommentFailure | null> {
    try {
      if (submission.kind === "assign") {
        await assign.mutateAsync({
          commentId: submission.commentId,
          input: { assigneeUserId: submission.assigneeUserId },
          idempotencyKey: submission.idempotencyKey,
        });
      } else {
        await transition.mutateAsync({
          commentId: submission.commentId,
          action: "reopen",
          input: { expectedVersion: submission.expectedVersion, reason: submission.reason },
          idempotencyKey: submission.idempotencyKey,
        });
      }
      return null;
    } catch (error) {
      const failure = failureOf(error, submission.kind === "assign" ? "assigneeUserId" : "reason");
      if (failure.kind === "field") return failure;
      await reload();
      const fresh = reloadedThread();
      const expectedVersion = fresh?.assignment?.version;
      if (failure.kind === "message") return { ...failure, expectedVersion };
      const stillAllowed = (fresh ?? thread).allowedActions[submission.kind];
      return {
        kind: "conflict",
        title: "This comment changed after you opened this dialog.",
        detail: `It has been reloaded. ${stillAllowed ? "Check it, then confirm again." : "This action is no longer available."}`,
        expectedVersion,
      };
    }
  }

  function onAction(action: CommentAssignmentAction) {
    if (action === "assign" || action === "reopen") {
      setNotice(null);
      setDialog(action);
      return;
    }
    void runDirect(action);
  }

  return (
    <div data-slot="update-comment-assignment" className="flex min-w-0 flex-col gap-1">
      <AssignedCommentBar thread={thread} onAction={onAction} pendingAction={pending} />
      <p
        ref={noticeRef}
        tabIndex={-1}
        role={notice?.alert ? "alert" : "status"}
        data-slot="assignment-notice"
        className={notice === null ? "sr-only" : notice.alert ? "text-sm text-danger-text outline-none" : "text-sm text-text-secondary outline-none"}
      >
        {notice?.text ?? ""}
      </p>
      <AssignCommentDialog
        thread={thread}
        kind={dialog}
        copy={DIALOG_COPY}
        dataAttributes={(kind) => ({ "data-comment-assignment-dialog": kind })}
        renderAssigneePicker={({ disabled, onSelect }) => (
          <PersonPicker projectId={projectId} label="Assignee" disabled={disabled} onSelect={onSelect} />
        )}
        submit={submitDialog}
        onCommitted={(kind) => announce(DONE_TEXT[kind], false)}
        onClose={() => setDialog(null)}
      />
    </div>
  );
}
