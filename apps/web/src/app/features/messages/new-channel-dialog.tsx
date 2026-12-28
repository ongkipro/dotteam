import {
  openConversationRequestSchema,
  RETAINED_HISTORY_DISCLOSURE,
} from "@dotteam/shared/contracts/conversations";
import { useNavigate } from "@tanstack/react-router";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "../../api/client";
import { useOpenConversation, type ChannelTeam } from "../../api/conversations";
import { ROOM_HEADING_ID } from "./room-pane";

interface Failure {
  field: "teamId" | "name" | null;
  message: string;
}

function failureOf(error: unknown): Failure {
  if (error instanceof ApiError) {
    const nameError = error.fieldErrors.name?.[0];
    const teamError = error.fieldErrors.teamId?.[0];
    if (nameError !== undefined) return { field: "name", message: nameError };
    if (teamError !== undefined) return { field: "teamId", message: teamError };
    if (error.status === 403 || error.status === 404) {
      return { field: "teamId", message: "You cannot create a channel in this team any more. Choose another team." };
    }
    if (error.code === "RATE_LIMITED") {
      const minutes = Math.ceil((error.retryAfterSeconds ?? 3600) / 60);
      return {
        field: null,
        message: `You created many channels in a short time. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      };
    }
  }
  return { field: null, message: "No confirmation came back. Try again; this never creates the channel twice." };
}

/**
 * Creates a team channel (UI-11): the team, a name, who will read it and the
 * retained-history disclosure (DEC-034) before the one confirming button. A
 * channel that exists already opens instead. For the `owner` outside the team
 * the list shows the new channel but does not open it: that read is recorded,
 * so the person starts it.
 */
export function NewChannelDialog({
  teams,
  returnFocusRef,
  onClose,
}: {
  /** Teams the person may create a channel in; at least one. */
  teams: readonly ChannelTeam[];
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const create = useOpenConversation();
  const [teamId, setTeamId] = useState(teams.length === 1 ? teams[0]!.id : "");
  const [name, setName] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  /** The key belongs to one team and name: a changed form is another request. */
  const sent = useRef<{ content: string; key: string } | null>(null);
  const opened = useRef(false);
  const teamLabelId = useId();
  const nameId = useId();
  const errorId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const teamRef = useRef<HTMLButtonElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const team = teams.find(({ id }) => id === teamId);
  const { isPending } = create;

  // The controls are disabled while the request runs, so focus waits until they are not.
  useEffect(() => {
    if (failure === null || isPending) return;
    const target = failure.field === "teamId" ? teamRef : failure.field === "name" ? nameRef : submitRef;
    target.current?.focus();
  }, [failure, isPending]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending) return;
    if (team === undefined) {
      setFailure({ field: "teamId", message: "Choose a team." });
      return;
    }
    const parsed = openConversationRequestSchema.safeParse({ kind: "team", teamId, name });
    if (!parsed.success) {
      setFailure({ field: "name", message: parsed.error.issues[0]?.message ?? "Check the name." });
      return;
    }
    setFailure(null);
    const content = JSON.stringify(parsed.data);
    if (sent.current?.content !== content) sent.current = { content, key: crypto.randomUUID() };
    try {
      const { conversation, mutationId } = await create.mutateAsync({
        input: parsed.data,
        idempotencyKey: sent.current.key,
      });
      const created = mutationId !== null;
      if (conversation.access === "oversight") {
        toast.success(created ? `Channel “${conversation.name}” created.` : `“${conversation.name}” exists already. It is in the list.`);
      } else {
        if (!created) toast.info(`“${conversation.name}” exists already, so it was opened.`);
        opened.current = true;
        await navigate({ to: "/app/messages/$conversationId", params: { conversationId: conversation.id } });
      }
      onClose();
    } catch (error) {
      setFailure(failureOf(error));
    }
  }

  const errorFor = (field: Failure["field"]) =>
    failure?.field === field ? (
      <p id={errorId} role="alert" className="text-sm text-danger-text">
        {failure.message}
      </p>
    ) : null;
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
          // Until now the dialog held the focus, so an opened channel gets it here.
          event.preventDefault();
          const heading = opened.current ? document.getElementById(ROOM_HEADING_ID) : null;
          (heading ?? returnFocusRef.current)?.focus();
        }}
      >
        <DialogHeader className="text-start">
          <DialogTitle>New team channel</DialogTitle>
          <DialogDescription className="text-text-secondary">
            Everyone in the team can read and post in it.
          </DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <div className="flex flex-col gap-2">
              <span id={teamLabelId} className="text-sm font-medium">
                Team
              </span>
              <Select
                value={teamId}
                disabled={isPending}
                onValueChange={(next) => {
                  setTeamId(next);
                  setFailure(null);
                }}
              >
                <SelectTrigger
                  ref={teamRef}
                  aria-labelledby={teamLabelId}
                  aria-invalid={failure?.field === "teamId" ? true : undefined}
                  aria-describedby={failure?.field === "teamId" ? errorId : undefined}
                  className="w-full min-w-0"
                >
                  <SelectValue placeholder="Choose a team" />
                </SelectTrigger>
                <SelectContent className="max-w-[calc(100vw-2rem)]">
                  {teams.map((choice) => (
                    <SelectItem key={choice.id} value={choice.id} className="[overflow-wrap:anywhere]">
                      {choice.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errorFor("teamId")}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={nameId}>Channel name</Label>
              <Input
                ref={nameRef}
                id={nameId}
                value={name}
                autoComplete="off"
                disabled={isPending}
                aria-invalid={failure?.field === "name" ? true : undefined}
                aria-describedby={failure?.field === "name" ? errorId : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  setFailure(null);
                }}
                className={DIALOG_FIELD}
              />
              {errorFor("name")}
            </div>
            <div data-slot="channel-audience" className="flex flex-col gap-1 rounded-md border border-border bg-surface p-3 text-sm">
              <p className="font-medium text-foreground">Who can read it</p>
              {team === undefined ? null : (
                <p className="text-text-secondary [overflow-wrap:anywhere]">
                  {team.memberCount} {team.memberCount === 1 ? "person" : "people"} in {team.name} now.
                  {team.isMember ? "" : " You are not in this team: you cannot post, and your reading is recorded."}
                </p>
              )}
              <p data-slot="retained-history" className="text-text-secondary">
                {RETAINED_HISTORY_DISCLOSURE}
              </p>
            </div>
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
            {errorFor(null)}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className={DIALOG_BUTTON}
                disabled={isPending}
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button ref={submitRef} type="submit" className={DIALOG_BUTTON} disabled={isPending}>
                {isPending ? "Creating…" : "Create channel"}
              </Button>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </form>
      </DialogContent>
    </Dialog>
  );
}
