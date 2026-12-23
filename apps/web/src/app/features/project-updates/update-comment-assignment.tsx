import {
  COMMENT_ASSIGNMENT_REJECTION_REASONS,
  COMMENT_REOPEN_REASON_MAX_LENGTH,
  type CommentThread,
} from "@dotteam/shared/contracts/comments";
import type { TaskPerson } from "@dotteam/shared/contracts/tasks";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent } from "react";
import { AssignedCommentBar } from "@/components/coordination/assigned-comment-bar";
import type { CommentAssignmentAction } from "@/components/coordination/logic/assigned-comment";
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
import { FULL_SCREEN_BELOW_MD, TOUCH_BUTTON } from "../task-detail/task-command-dialog";

// Assigned comment on a posted update (`ui.project-updates`, TASK-093,
// `B03-L2-10`): the kit's `AssignedCommentBar` under each top-level comment
// (through `CommentThread`'s `renderThreadFooter`), with the writes this
// screen owns. Assign opens a dialog with the project people picker; Reopen
// opens a dialog asking for the reason; Acknowledge and Resolve send at once.
// Every dialog opening is one session with one Idempotency-Key, reused on
// every retry of it; the version shown is `expectedVersion`. A `409` reloads
// the threads and says so. The bar offers only the server's `allowedActions`.
// An assignment never changes the update or the comment.

type Dialogs = "assign" | "reopen";

/** One key per dialog session or direct action; the Worker accepts `[A-Za-z0-9._:-]{1,128}`. */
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

export function UpdateCommentAssignment({ thread, updateId, projectId }: {
  thread: CommentThread;
  updateId: string;
  projectId: string;
}) {
  const parent: CommentParentRef = { kind: "update", updateId };
  const queryClient = useQueryClient();
  const transition = useCommentAssignmentTransition(parent);
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  const [pending, setPending] = useState<CommentAssignmentAction | null>(null);
  const [notice, setNotice] = useState<{ alert: boolean; text: string } | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);

  async function reload() {
    await queryClient.invalidateQueries({ queryKey: commentQueryKeys.list(parent) });
  }

  function announce(text: string, alert: boolean) {
    setNotice({ alert, text });
    // The pressed button may be gone with the new status: focus goes to the message.
    requestAnimationFrame(() => noticeRef.current?.focus());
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
      <AssignmentDialog
        thread={thread}
        parent={parent}
        projectId={projectId}
        open={dialog}
        onClose={() => setDialog(null)}
        onCommitted={(action) => announce(DONE_TEXT[action], false)}
      />
    </div>
  );
}

function AssignmentDialog({
  thread,
  parent,
  projectId,
  open,
  onClose,
  onCommitted,
}: {
  thread: CommentThread;
  parent: CommentParentRef;
  projectId: string;
  open: Dialogs | null;
  onClose: () => void;
  onCommitted: (action: Dialogs) => void;
}) {
  // The kind stays rendered while the dialog animates closed.
  const [shown, setShown] = useState(open);
  if (open !== null && open !== shown) setShown(open);
  return (
    <Dialog open={open !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        data-comment-assignment-dialog={shown ?? ""}
        // Both forms end with a full-size Close button; the kit's 16 px corner X is below the target size.
        showCloseButton={false}
        className={FULL_SCREEN_BELOW_MD}
      >
        <DialogHeader className="text-start">
          <DialogTitle>{shown === "reopen" ? "Reopen assignment" : "Assign comment"}</DialogTitle>
          <DialogDescription>
            {shown === "reopen"
              ? "Say why this needs another look. The comment and the update stay as they are."
              : "Choose a project member to follow up on this comment. The comment and the update stay as they are."}
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open: each opening is a new dialog session with its own key. */}
        {open === "assign" ? (
          <AssignForm thread={thread} parent={parent} projectId={projectId} onClose={onClose} onCommitted={onCommitted} />
        ) : null}
        {open === "reopen" ? (
          <ReopenForm thread={thread} parent={parent} onClose={onClose} onCommitted={onCommitted} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function FailureMessage({ failure, stillAllowed }: { failure: Failure | null; stillAllowed: boolean }) {
  if (failure?.kind === "conflict") {
    return (
      <div role="alert" data-assignment-conflict="" className="flex flex-col gap-1 rounded-md border border-border p-3 text-sm">
        <p className="font-medium text-foreground">This comment changed after you opened this dialog.</p>
        <p className="text-text-secondary">
          It has been reloaded. {stillAllowed ? "Check it, then confirm again." : "This action is no longer available."}
        </p>
      </div>
    );
  }
  if (failure?.kind === "message") {
    return (
      <p role="alert" className="text-sm text-danger-text">
        {failure.message}
      </p>
    );
  }
  return null;
}

function AssignForm({
  thread,
  parent,
  projectId,
  onClose,
  onCommitted,
}: {
  thread: CommentThread;
  parent: CommentParentRef;
  projectId: string;
  onClose: () => void;
  onCommitted: (action: Dialogs) => void;
}) {
  const assign = useAssignComment(parent);
  const queryClient = useQueryClient();
  const [idempotencyKey] = useState(() => newIdempotencyKey("assign"));
  const [assignee, setAssignee] = useState<TaskPerson | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pending, setPending] = useState(false);
  const stillAllowed = thread.allowedActions.assign;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !stillAllowed) return;
    if (assignee === null) {
      setFailure({ kind: "field", message: "Choose who to assign." });
      return;
    }
    setPending(true);
    setFailure(null);
    try {
      await assign.mutateAsync({ commentId: thread.id, input: { assigneeUserId: assignee.id }, idempotencyKey });
    } catch (error) {
      const next = failureOf(error, "assigneeUserId");
      setFailure(next);
      if (next.kind !== "field") await queryClient.invalidateQueries({ queryKey: commentQueryKeys.list(parent) });
      setPending(false);
      return;
    }
    setPending(false);
    onCommitted("assign");
    onClose();
  }

  const fieldError = failure?.kind === "field" ? failure.message : undefined;
  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <PersonPicker
          projectId={projectId}
          label="Assignee"
          disabled={pending}
          onSelect={(person) => {
            setAssignee(person);
            if (failure?.kind === "field") setFailure(null);
          }}
        />
        <p data-slot="assignment-assignee" className="text-sm text-text-secondary">
          {assignee === null ? "No one chosen yet." : `Assign to ${personName(assignee.name)}`}
        </p>
        {fieldError ? (
          <p role="alert" className="text-sm text-danger-text">
            {fieldError}
          </p>
        ) : null}
      </div>
      <FailureMessage failure={failure} stillAllowed={stillAllowed} />
      <DialogFooter className="gap-2">
        <DialogClose asChild>
          <Button type="button" variant="outline" className={TOUCH_BUTTON}>
            Close
          </Button>
        </DialogClose>
        <Button type="submit" className={TOUCH_BUTTON} disabled={pending || !stillAllowed}>
          {pending ? "Assigning…" : "Assign"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ReopenForm({
  thread,
  parent,
  onClose,
  onCommitted,
}: {
  thread: CommentThread;
  parent: CommentParentRef;
  onClose: () => void;
  onCommitted: (action: Dialogs) => void;
}) {
  const transition = useCommentAssignmentTransition(parent);
  const queryClient = useQueryClient();
  const [idempotencyKey] = useState(() => newIdempotencyKey("reopen"));
  // The version this dialog loaded; a `409` moves it to the reloaded one.
  const [expectedVersion, setExpectedVersion] = useState(thread.assignment?.version ?? 1);
  const [reason, setReason] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pending, setPending] = useState(false);
  const reasonId = useId();
  const errorId = useId();
  const stillAllowed = thread.allowedActions.reopen;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !stillAllowed) return;
    if (reason.trim() === "") {
      setFailure({ kind: "field", message: "Enter a reason." });
      return;
    }
    setPending(true);
    setFailure(null);
    try {
      await transition.mutateAsync({
        commentId: thread.id,
        action: "reopen",
        input: { expectedVersion, reason },
        idempotencyKey,
      });
    } catch (error) {
      const next = failureOf(error, "reason");
      setFailure(next);
      if (next.kind !== "field") {
        await queryClient.invalidateQueries({ queryKey: commentQueryKeys.list(parent) });
        const threads = queryClient.getQueryData<{ pages: { items: CommentThread[] }[] }>(commentQueryKeys.list(parent));
        const fresh = threads?.pages.flatMap((page) => page.items).find((item) => item.id === thread.id);
        if (fresh?.assignment) setExpectedVersion(fresh.assignment.version);
      }
      setPending(false);
      return;
    }
    setPending(false);
    onCommitted("reopen");
    onClose();
  }

  const fieldError = failure?.kind === "field" ? failure.message : undefined;
  return (
    <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={reasonId}>Reason</Label>
        <Textarea
          id={reasonId}
          value={reason}
          maxLength={COMMENT_REOPEN_REASON_MAX_LENGTH}
          disabled={pending}
          required
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? errorId : undefined}
          onChange={(event) => {
            setReason(event.target.value);
            if (failure?.kind === "field") setFailure(null);
          }}
          className="min-h-24"
        />
        {fieldError ? (
          <p id={errorId} className="text-sm text-danger-text">
            {fieldError}
          </p>
        ) : null}
      </div>
      <FailureMessage failure={failure} stillAllowed={stillAllowed} />
      <DialogFooter className="gap-2">
        <DialogClose asChild>
          <Button type="button" variant="outline" className={TOUCH_BUTTON}>
            Close
          </Button>
        </DialogClose>
        <Button type="submit" className={TOUCH_BUTTON} disabled={pending || !stillAllowed}>
          {pending ? "Reopening…" : "Reopen"}
        </Button>
      </DialogFooter>
    </form>
  );
}
