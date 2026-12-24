import { COMMENT_REOPEN_REASON_MAX_LENGTH } from "@dotteam/shared/contracts/comments";
import type { TaskPerson } from "@dotteam/shared/contracts/tasks";
import { useId, useState, type FormEvent, type ReactNode } from "react";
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
import { personName } from "../execution/logic/task-labels";
import type { AssignedCommentThread } from "./logic/assigned-comment";

// Assign and Reopen dialog of an assigned comment (`ui.coordination-kit`,
// TASK-099; one copy for the task comments of TASK-091 and the update
// comments of TASK-093, `B03-L2-10`). Presentational like the rest of the
// kit: the screen sends the write (`submit`) and reads a refusal into an
// `AssignCommentFailure`; the dialog never calls the API. Each opening mounts
// a new form, so each opening is one session with one Idempotency-Key, reused
// on every retry of it. Reopen sends the version the dialog loaded as
// `expectedVersion` and moves to the version a refusal reports (after a `409`
// reload). Submit stays disabled while the thread no longer allows the
// action. The corner close button (44 px below 640 px, 32 px from `sm`), the
// footer Close and Escape all close it. The comment and its task or update
// never change.

export type AssignCommentDialogKind = "assign" | "reopen";

/** One write the dialog asks the screen to send. */
export type AssignCommentSubmission =
  | { kind: "assign"; commentId: string; idempotencyKey: string; assigneeUserId: string }
  | { kind: "reopen"; commentId: string; idempotencyKey: string; expectedVersion: number; reason: string };

/**
 * A refused write as the screen reads it: `field` shows at the assignee or
 * reason field; `conflict` and `message` show above the footer, after the
 * screen reloaded the threads, and may carry the reloaded assignment version.
 */
export type AssignCommentFailure =
  | { kind: "field"; message: string }
  | { kind: "conflict"; title: string; detail: string; expectedVersion?: number }
  | { kind: "message"; message: string; expectedVersion?: number };

/** The words of one screen's dialogs. */
export interface AssignCommentDialogCopy {
  assignTitle: string;
  assignDescription: string;
  reopenTitle: string;
  reopenDescription: string;
  /** Shown when Assign is pressed with nobody chosen. */
  assigneeRequired: string;
  /** Shown when Reopen is pressed with a blank reason. */
  reasonRequired: string;
  /** The line under the picker: the chosen person's display name, or `null` before a choice. */
  assigneeChoice: (name: string | null) => string;
}

/** What the screen's assignee picker gets from the dialog. */
export interface AssigneePickerSlot {
  disabled: boolean;
  selected: TaskPerson | null;
  onSelect: (person: TaskPerson) => void;
}

export interface AssignCommentDialogProps {
  thread: AssignedCommentThread;
  /** The open dialog; `null` closes it (the last one stays rendered while it animates closed). */
  kind: AssignCommentDialogKind | null;
  copy: AssignCommentDialogCopy;
  /** The content's `data-*` hooks for the open kind (tests and evidence). */
  dataAttributes?: (kind: AssignCommentDialogKind) => Record<`data-${string}`, string>;
  /** The project people picker (it reads the API, so the screen renders it). */
  renderAssigneePicker: (slot: AssigneePickerSlot) => ReactNode;
  /** Sends the write; resolves `null` once committed, else the refusal. Never rejects. */
  submit: (submission: AssignCommentSubmission) => Promise<AssignCommentFailure | null>;
  /** After a committed write, just before the dialog asks to close. */
  onCommitted: (kind: AssignCommentDialogKind, assignee: TaskPerson | null) => void;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}

/** Full screen below 768 px, the centered dialog from `md` (docs/spec/03 "Detail / composer"). */
const FULL_SCREEN_BELOW_MD =
  "inset-0 h-dvh max-w-full translate-x-0 translate-y-0 content-start overflow-y-auto rounded-none border-0 sm:max-w-full md:inset-auto md:top-[50%] md:left-[50%] md:h-auto md:max-h-[calc(100dvh-4rem)] md:max-w-lg md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-lg md:border";

/** 44 px touch targets below 768 px; 36 px from `md`. */
const TOUCH_BUTTON = "h-11 md:h-9";

/** One key per dialog opening; the Worker accepts `[A-Za-z0-9._:-]{1,128}`. */
function newIdempotencyKey(kind: AssignCommentDialogKind): string {
  return `web-comment-${kind}:${crypto.randomUUID()}`;
}

export function AssignCommentDialog({
  thread,
  kind,
  copy,
  dataAttributes,
  renderAssigneePicker,
  submit,
  onCommitted,
  onClose,
  onCloseAutoFocus,
}: AssignCommentDialogProps) {
  // The kind stays rendered while the dialog animates closed.
  const [shown, setShown] = useState<AssignCommentDialogKind>(kind ?? "assign");
  if (kind !== null && kind !== shown) setShown(kind);
  const committed = (done: AssignCommentDialogKind, assignee: TaskPerson | null) => {
    onCommitted(done, assignee);
    onClose();
  };
  return (
    <Dialog open={kind !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent {...dataAttributes?.(shown)} className={FULL_SCREEN_BELOW_MD} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader className="text-start">
          <DialogTitle>{shown === "reopen" ? copy.reopenTitle : copy.assignTitle}</DialogTitle>
          <DialogDescription>{shown === "reopen" ? copy.reopenDescription : copy.assignDescription}</DialogDescription>
        </DialogHeader>
        {/* Mounted only while open: each opening is a new dialog session with its own key. */}
        {kind === "assign" ? (
          <AssignForm
            key={`assign-${thread.id}`}
            thread={thread}
            copy={copy}
            renderAssigneePicker={renderAssigneePicker}
            submit={submit}
            onCommitted={(assignee) => committed("assign", assignee)}
          />
        ) : null}
        {kind === "reopen" ? (
          <ReopenForm
            key={`reopen-${thread.id}`}
            thread={thread}
            copy={copy}
            submit={submit}
            onCommitted={() => committed("reopen", null)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function FailureNotice({ failure }: { failure: AssignCommentFailure | null }) {
  if (failure?.kind === "conflict") {
    return (
      <div
        role="alert"
        data-comment-assignment-error=""
        data-assignment-conflict=""
        className="flex flex-col gap-1 rounded-md border border-border p-3 text-sm"
      >
        <p className="font-medium text-foreground">{failure.title}</p>
        <p className="text-text-secondary">{failure.detail}</p>
      </div>
    );
  }
  if (failure?.kind === "message") {
    return (
      <p role="alert" data-comment-assignment-error="" className="text-sm text-danger-text">
        {failure.message}
      </p>
    );
  }
  return null;
}

function FormFooter({ submitLabel, pendingLabel, pending, allowed }: {
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  allowed: boolean;
}) {
  return (
    <DialogFooter className="gap-2">
      <DialogClose asChild>
        <Button type="button" variant="outline" className={TOUCH_BUTTON}>
          Close
        </Button>
      </DialogClose>
      <Button type="submit" className={TOUCH_BUTTON} disabled={pending || !allowed}>
        {pending ? pendingLabel : submitLabel}
      </Button>
    </DialogFooter>
  );
}

function AssignForm({
  thread,
  copy,
  renderAssigneePicker,
  submit,
  onCommitted,
}: {
  thread: AssignedCommentThread;
  copy: AssignCommentDialogCopy;
  renderAssigneePicker: AssignCommentDialogProps["renderAssigneePicker"];
  submit: AssignCommentDialogProps["submit"];
  onCommitted: (assignee: TaskPerson) => void;
}) {
  const [idempotencyKey] = useState(() => newIdempotencyKey("assign"));
  const [assignee, setAssignee] = useState<TaskPerson | null>(null);
  const [failure, setFailure] = useState<AssignCommentFailure | null>(null);
  const [pending, setPending] = useState(false);
  const allowed = thread.allowedActions.assign;

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !allowed) return;
    if (assignee === null) {
      setFailure({ kind: "field", message: copy.assigneeRequired });
      return;
    }
    setPending(true);
    setFailure(null);
    let refused: AssignCommentFailure | null;
    try {
      refused = await submit({ kind: "assign", commentId: thread.id, idempotencyKey, assigneeUserId: assignee.id });
    } finally {
      setPending(false);
    }
    if (refused !== null) {
      setFailure(refused);
      return;
    }
    onCommitted(assignee);
  }

  return (
    <form noValidate onSubmit={(event) => void send(event)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        {renderAssigneePicker({
          disabled: pending,
          selected: assignee,
          onSelect: (person) => {
            setAssignee(person);
            if (failure?.kind === "field") setFailure(null);
          },
        })}
        <p
          data-slot="assignment-assignee"
          data-comment-assignee-choice=""
          aria-live="polite"
          className="text-sm text-text-secondary"
        >
          {copy.assigneeChoice(assignee === null ? null : personName(assignee.name))}
        </p>
        {failure?.kind === "field" ? (
          <p role="alert" className="text-sm text-danger-text">
            {failure.message}
          </p>
        ) : null}
      </div>
      <FailureNotice failure={failure} />
      <FormFooter submitLabel="Assign" pendingLabel="Assigning…" pending={pending} allowed={allowed} />
    </form>
  );
}

function ReopenForm({
  thread,
  copy,
  submit,
  onCommitted,
}: {
  thread: AssignedCommentThread;
  copy: AssignCommentDialogCopy;
  submit: AssignCommentDialogProps["submit"];
  onCommitted: () => void;
}) {
  const [idempotencyKey] = useState(() => newIdempotencyKey("reopen"));
  // The version this dialog loaded; a refusal after a `409` reload moves it to the reloaded one.
  const [expectedVersion, setExpectedVersion] = useState(thread.assignment?.version ?? 1);
  const [reason, setReason] = useState("");
  const [failure, setFailure] = useState<AssignCommentFailure | null>(null);
  const [pending, setPending] = useState(false);
  const reasonId = useId();
  const errorId = useId();
  const allowed = thread.allowedActions.reopen;

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !allowed) return;
    if (reason.trim() === "") {
      setFailure({ kind: "field", message: copy.reasonRequired });
      return;
    }
    setPending(true);
    setFailure(null);
    let refused: AssignCommentFailure | null;
    try {
      refused = await submit({
        kind: "reopen",
        commentId: thread.id,
        idempotencyKey,
        expectedVersion,
        reason: reason.trim(),
      });
    } finally {
      setPending(false);
    }
    if (refused !== null) {
      setFailure(refused);
      if (refused.kind !== "field" && refused.expectedVersion !== undefined) setExpectedVersion(refused.expectedVersion);
      return;
    }
    onCommitted();
  }

  const fieldError = failure?.kind === "field" ? failure.message : undefined;
  return (
    <form noValidate onSubmit={(event) => void send(event)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={reasonId}>Reason</Label>
        <Textarea
          id={reasonId}
          value={reason}
          maxLength={COMMENT_REOPEN_REASON_MAX_LENGTH}
          disabled={pending}
          required
          aria-invalid={fieldError !== undefined || undefined}
          aria-describedby={fieldError !== undefined ? errorId : undefined}
          onChange={(event) => {
            setReason(event.target.value);
            if (failure?.kind === "field") setFailure(null);
          }}
          className="min-h-24"
        />
        {fieldError !== undefined ? (
          <p id={errorId} className="text-sm text-danger-text">
            {fieldError}
          </p>
        ) : null}
      </div>
      <FailureNotice failure={failure} />
      <FormFooter submitLabel="Reopen" pendingLabel="Reopening…" pending={pending} allowed={allowed} />
    </form>
  );
}
