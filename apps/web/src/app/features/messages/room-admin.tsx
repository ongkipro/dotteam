import {
  renameConversationRequestSchema,
  type ConversationDetail,
} from "@dotteam/shared/contracts/conversations";
import { useQueryClient } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DIALOG_BUTTON,
  DIALOG_FIELD,
  DIALOG_FORM,
  RESPONSIVE_DIALOG_FRAME,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "@/components/ui/responsive-dialog";
import { ApiError } from "../../api/client";
import { reloadRoom, useChangeRoom, type RoomChange } from "../../api/conversations";
import { ROOM_HEADING_ID } from "./room-pane";
import { useKeptFocus } from "./use-kept-focus";

// Rename and Archive of a team channel (`ui.message-admin`, TASK-193, UI-11).
// They show only while the room answer permits them; the server decides again.
// A dialog keeps the room as it was when it opened and sends that version, so a
// change by someone else is never overwritten unseen: the person reloads first.

type Command = "rename" | "archive";

const toRoomHeading = () => document.getElementById(ROOM_HEADING_ID)?.focus();

export function RoomAdmin({ room }: { room: ConversationDetail }) {
  const { rename, archive } = room.allowedActions;
  const [open, setOpen] = useState<{ command: Command; room: ConversationDetail } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      {rename || archive ? (
        <RoomMenu triggerRef={triggerRef} rename={rename} archive={archive} onChoose={(command) => setOpen({ command, room })} />
      ) : null}
      {open === null ? null : (
        <RoomChangeDialog
          command={open.command}
          opened={open.room}
          // The button goes away with the last action.
          returnFocus={() => (triggerRef.current === null ? toRoomHeading() : triggerRef.current.focus())}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

function RoomMenu({
  triggerRef,
  rename,
  archive,
  onChoose,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  rename: boolean;
  archive: boolean;
  onChoose: (command: Command) => void;
}) {
  /** The menu closed for a dialog, which has the focus now. */
  const chosen = useRef(false);
  useKeptFocus(triggerRef, ROOM_HEADING_ID);
  const choose = (command: Command) => {
    chosen.current = true;
    onChoose(command);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          size="icon"
          aria-label="Manage channel"
          className="size-11 shrink-0 md:size-9"
        >
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (chosen.current) event.preventDefault();
          // The open menu went away together with its button.
          else if (triggerRef.current === null) {
            event.preventDefault();
            toRoomHeading();
          }
          chosen.current = false;
        }}
      >
        {rename ? (
          <DropdownMenuItem className="min-h-11 md:min-h-8" onSelect={() => choose("rename")}>
            Rename
          </DropdownMenuItem>
        ) : null}
        {archive ? (
          <DropdownMenuItem variant="destructive" className="min-h-11 md:min-h-8" onSelect={() => choose("archive")}>
            Archive
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface Failure {
  field: boolean;
  message: string;
}

function failureOf(error: unknown, command: Command): Failure {
  if (error instanceof ApiError) {
    const nameError = error.fieldErrors.name?.[0];
    if (nameError !== undefined) return { field: true, message: nameError };
    if (error.status > 0 && error.status < 500) return { field: false, message: "The channel was not changed. Try again." };
  }
  return { field: false, message: `No confirmation came back. Try again; this never ${command}s the channel twice.` };
}

/** What the person has to know before they go on. */
type Step = "ready" | "changed" | "reloaded" | "ended";

function RoomChangeDialog({
  command,
  opened,
  returnFocus,
  onClose,
}: {
  command: Command;
  opened: ConversationDetail;
  returnFocus: () => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const change = useChangeRoom(opened.id);
  /** The room whose version is sent. */
  const [room, setRoom] = useState(opened);
  const [name, setName] = useState(opened.name);
  const [step, setStep] = useState<Step>("ready");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [reloading, setReloading] = useState(false);
  /** The key belongs to one name and version: anything else is another request. */
  const sent = useRef<{ content: string; key: string } | null>(null);
  const nameId = useId();
  const errorId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const mainRef = useRef<HTMLButtonElement>(null);
  const isRename = command === "rename";
  const busy = change.isPending || reloading;

  /** Set with every outcome, so typing, which only clears a message, moves nothing. */
  const moveFocus = useRef(false);

  // The controls are disabled while a request runs and lose the focus.
  useEffect(() => {
    if (busy || !moveFocus.current) return;
    moveFocus.current = false;
    const toName = isRename && (failure === null ? step === "reloaded" : failure.field);
    (toName ? nameRef : mainRef).current?.focus();
  }, [busy, failure, step, isRename]);

  function show(outcome: { step?: Step; failure?: Failure }) {
    moveFocus.current = true;
    if (outcome.step !== undefined) setStep(outcome.step);
    setFailure(outcome.failure ?? null);
  }

  async function reload() {
    setFailure(null);
    setReloading(true);
    try {
      const now = await reloadRoom(queryClient, room.id);
      // Not open to the person any more: the room is cleared, and this dialog with it.
      if (now === null) return;
      setRoom(now);
      show({ step: now.allowedActions[command] ? "reloaded" : "ended" });
    } catch {
      show({ step: "changed", failure: { field: false, message: "The channel could not be loaded. Try again." } });
    } finally {
      setReloading(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (step === "ended") return onClose();
    if (step === "changed") return reload();
    let input: RoomChange = { expectedVersion: room.version };
    if (isRename) {
      const parsed = renameConversationRequestSchema.safeParse({ name, ...input });
      if (!parsed.success) {
        show({ failure: { field: true, message: parsed.error.issues[0]?.message ?? "Check the name." } });
        return;
      }
      if (parsed.data.name === room.name) {
        show({ failure: { field: true, message: "The channel has this name already." } });
        return;
      }
      input = parsed.data;
    }
    setFailure(null);
    const content = JSON.stringify(input);
    if (sent.current?.content !== content) sent.current = { content, key: crypto.randomUUID() };
    try {
      await change.mutateAsync({ change: input, idempotencyKey: sent.current.key });
      toast.success(isRename ? "Channel renamed." : "Channel archived.");
      onClose();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      if (code === "VERSION_CONFLICT") show({ step: "changed" });
      // The right to do this, or the channel's state, is another one now.
      else if (code === "FORBIDDEN" || code === "TRANSITION_REJECTED") await reload();
      else {
        if (code === "IDEMPOTENCY_CONFLICT") sent.current = null;
        show({ failure: failureOf(error, command) });
      }
    }
  }

  const mainLabel =
    step === "ended"
      ? "Close"
      : step === "changed"
        ? reloading
          ? "Reloading…"
          : "Reload channel"
        : isRename
          ? change.isPending
            ? "Renaming…"
            : "Rename channel"
          : change.isPending
            ? "Archiving…"
            : "Archive channel";
  const stepText = {
    ready: null,
    changed: `Someone changed this channel while this dialog was open, so it was not ${command}d. Reload it to see the current name.${isRename ? " The name you typed stays." : ""}`,
    reloaded: `This is the channel as it is now. Its name is “${room.name}”.`,
    ended:
      room.readOnlyReason === null
        ? `You cannot ${command} this channel any more.`
        : "This channel is archived now. Nobody can change it any more.",
  }[step];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        role={isRename ? "dialog" : "alertdialog"}
        showCloseButton={false}
        // The scrim sets it apart; the UI gate allows an alert dialog no wide shadow.
        className={`${RESPONSIVE_DIALOG_FRAME} shadow-xs`}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader className="min-w-0 text-start">
          <DialogTitle className="leading-6 [overflow-wrap:anywhere]">
            {isRename ? "Rename channel" : `Archive “${room.name}”?`}
          </DialogTitle>
          <DialogDescription className="text-text-secondary [overflow-wrap:anywhere]">
            {isRename
              ? `“${room.name}” gets the new name for everyone. Its messages and links stay.`
              : "Nobody can post in it any more. Its members can still read it."}
          </DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            {step === "ended" ? null : isRename ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor={nameId}>Channel name</Label>
                <Input
                  ref={nameRef}
                  id={nameId}
                  value={name}
                  autoComplete="off"
                  disabled={busy}
                  aria-invalid={failure?.field ? true : undefined}
                  aria-describedby={failure?.field ? errorId : undefined}
                  onChange={(event) => {
                    setName(event.target.value);
                    setFailure(null);
                  }}
                  className={DIALOG_FIELD}
                />
                {failure?.field ? (
                  <p id={errorId} role="alert" className="text-sm text-danger-text">
                    {failure.message}
                  </p>
                ) : null}
              </div>
            ) : (
              <ul data-slot="archive-effects" className="flex list-disc flex-col gap-1 ps-5 text-foreground [overflow-wrap:anywhere]">
                <li>You cannot undo this. An archived channel cannot be opened for messages again.</li>
                <li>The name stays taken. No other channel in {room.kind === "team" ? room.team.name : "the team"} can use it.</li>
              </ul>
            )}
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
            {stepText === null ? null : (
              <p role={step === "reloaded" ? "status" : "alert"} data-slot="room-change-step" className="text-sm text-foreground [overflow-wrap:anywhere]">
                {stepText}
              </p>
            )}
            {failure === null || failure.field ? null : (
              <p role="alert" className="text-sm text-danger-text">
                {failure.message}
              </p>
            )}
            <DialogFooter>
              {step === "ended" ? null : (
                <Button type="button" variant="outline" className={DIALOG_BUTTON} disabled={busy} onClick={onClose}>
                  Cancel
                </Button>
              )}
              <Button
                ref={mainRef}
                type="submit"
                variant={isRename || step === "changed" || step === "ended" ? "default" : "destructive"}
                className={DIALOG_BUTTON}
                disabled={busy}
              >
                {mainLabel}
              </Button>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </form>
      </DialogContent>
    </Dialog>
  );
}
