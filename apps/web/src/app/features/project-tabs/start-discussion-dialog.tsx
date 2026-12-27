import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DIALOG_BUTTON, RESPONSIVE_DIALOG_FRAME, ResponsiveDialogPinned } from "@/components/ui/responsive-dialog";
import { ApiError } from "../../api/client";
import { useOpenConversation } from "../../api/conversations";
import type { MessagesOrigin } from "../messages/messages-search";
import { ROOM_HEADING_ID } from "../messages/room-pane";

function failureText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403 || error.status === 404) return "You cannot start a discussion in this project any more.";
    if (error.code === "TRANSITION_REJECTED") return "This project is closed now, so nobody can start a discussion in it.";
    if (error.code === "RATE_LIMITED") {
      const minutes = Math.ceil((error.retryAfterSeconds ?? 3600) / 60);
      return `You started many conversations in a short time. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
    }
  }
  return "No confirmation came back. Try again; this never starts a second discussion.";
}

/** Confirms who will read the discussion of a project, starts it and opens it. One that someone else started meanwhile opens as well. */
export function StartDiscussionDialog({
  projectId,
  projectName,
  from,
  returnFocusTo,
  onClose,
}: {
  projectId: string;
  projectName: string;
  from: MessagesOrigin;
  /** Asked when the dialog closes: what opened it may be gone by then. */
  returnFocusTo: () => HTMLElement | null;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { mutateAsync, isPending } = useOpenConversation();
  /** One key for this dialog: a retry is the same request. */
  const [key] = useState(() => crypto.randomUUID());
  const [failure, setFailure] = useState<string | null>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  // The button is disabled while the request runs and loses the focus.
  useEffect(() => {
    if (failure !== null && !isPending) submitRef.current?.focus();
  }, [failure, isPending]);

  async function start() {
    setFailure(null);
    try {
      const { conversation } = await mutateAsync({ input: { kind: "project", projectId }, idempotencyKey: key });
      await navigate({ to: "/app/messages/$conversationId", params: { conversationId: conversation.id }, search: { from } });
      onClose();
    } catch (error) {
      setFailure(failureText(error));
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isPending) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={RESPONSIVE_DIALOG_FRAME}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (document.getElementById(ROOM_HEADING_ID) ?? returnFocusTo())?.focus();
        }}
      >
        <DialogHeader className="text-start">
          <DialogTitle>Start a discussion</DialogTitle>
          <DialogDescription className="text-text-secondary [overflow-wrap:anywhere]">
            Everyone who sees the project {projectName} can read and post in it, also people who get access later. It opens
            in Messages.
          </DialogDescription>
        </DialogHeader>
        <ResponsiveDialogPinned rule="mobile">
          {failure === null ? null : (
            <p role="alert" className="text-sm text-danger-text">
              {failure}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className={DIALOG_BUTTON} disabled={isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button ref={submitRef} type="button" className={DIALOG_BUTTON} disabled={isPending} onClick={() => void start()}>
              {isPending ? "Starting…" : "Start discussion"}
            </Button>
          </DialogFooter>
        </ResponsiveDialogPinned>
      </DialogContent>
    </Dialog>
  );
}
