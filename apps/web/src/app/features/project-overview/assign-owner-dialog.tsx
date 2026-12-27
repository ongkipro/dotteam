import { formatRoleLabel } from "../../lib/format";
import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent, type RefObject } from "react";
import { toast } from "sonner";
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
  PINNED_FOOTER_MOBILE_RULE,
  PINNED_FOOTER_RULE,
  RESPONSIVE_DIALOG_FRAME,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "@/components/ui/responsive-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { ApiError } from "../../api/client";
import { useReassignProjectOwner } from "../../api/member-admin";
import { memberQueryKeys } from "../../api/members";
import { projectQueryKeys } from "../../api/projects";
import { useEligibleOwners, type EligibleOwner } from "./eligible-owners";
import { displayName } from "./project-format";

// Owner-only Assign owner dialog of the UI-03 needs-owner notice (TASK-046):
// `PUT /api/v1/projects/:projectId/owner` (TASK-051) with one idempotency key
// per open dialog, reused on every retry, and the project version the dialog
// loaded. `409` and `422` stay inline and the dialog stays open; a `422` on
// the choice refreshes the eligible list. Built on `ui/responsive-dialog`.

const CHOICE_REQUIRED = "Choose a new accountable owner.";
const CONFLICT_MESSAGE =
  "This project changed after you opened this dialog. Reload it to see the current owner.";
const UNAVAILABLE_MESSAGE =
  "The owner could not be assigned. Check your connection, then try again.";

interface DialogSession {
  /** One per open dialog, reused on every retry. */
  idempotencyKey: string;
  /** The project version the dialog loaded (refreshed only by Reload project). */
  expectedVersion: number;
}

type InlineError =
  | { kind: "choice"; message: string }
  | { kind: "conflict" }
  | { kind: "form"; message: string };

function inlineErrorOf(error: ApiError): InlineError {
  switch (error.code) {
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "conflict" };
    case "VALIDATION_FAILED": {
      const ownerMessage = error.fieldErrors.ownerUserId?.[0];
      return ownerMessage
        ? { kind: "choice", message: ownerMessage }
        : { kind: "form", message: error.message };
    }
    case "TRANSITION_REJECTED":
    case "FORBIDDEN":
    case "NOT_FOUND":
      return { kind: "form", message: error.message };
    default:
      return { kind: "form", message: UNAVAILABLE_MESSAGE };
  }
}

export interface AssignOwnerDialogProps {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Reloads the project detail (409 recovery); resolves with the fresh version, if any. */
  reloadProject: () => Promise<number | undefined>;
  /** The Assign owner button of the notice; takes focus back when the dialog closes. */
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** Takes focus when the dialog closes on a project that no longer needs an owner. */
  onOwnerResolved: () => void;
}

export function AssignOwnerDialog({
  project,
  open,
  onOpenChange,
  reloadProject,
  triggerRef,
  onOwnerResolved,
}: AssignOwnerDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // Cancel and Escape close it; the kit's 16 px corner X is below the 24 px target floor
        // beside the TASK-092 leader actions (the same frame as `OverviewDialog`).
        showCloseButton={false}
        className={RESPONSIVE_DIALOG_FRAME}
        onCloseAutoFocus={(event) => {
          // The dialog is opened by a plain button, so focus returns here: to
          // that button, or, once the project has an owner and the button left
          // with the notice, to the new owner.
          event.preventDefault();
          if (project.needsOwner) {
            triggerRef.current?.focus();
          } else {
            onOwnerResolved();
          }
        }}
      >
        <DialogHeader className="text-start">
          <DialogTitle>Assign accountable owner</DialogTitle>
          <DialogDescription>
            Choose the workspace owner, or an active Director or CTO in one of this project’s
            teams.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open: each opening starts a new dialog session. */}
        <AssignOwnerForm
          project={project}
          reloadProject={reloadProject}
          onAssigned={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

interface AssignOwnerFormProps {
  project: ProjectDetail;
  reloadProject: () => Promise<number | undefined>;
  onAssigned: () => void;
}

function AssignOwnerForm({ project, reloadProject, onAssigned }: AssignOwnerFormProps) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<DialogSession>(() => ({
    idempotencyKey: crypto.randomUUID(),
    expectedVersion: project.version,
  }));
  const eligible = useEligibleOwners(project);
  const reassign = useReassignProjectOwner();
  const [selected, setSelected] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<InlineError | null>(null);
  const [reloading, setReloading] = useState(false);
  const legendId = useId();
  const choiceErrorId = useId();

  // A choice that left the list (after a refresh) is no longer selected.
  const selectedOwner = eligible.owners.find((owner) => owner.id === selected) ?? null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reassign.isPending) return;
    if (selectedOwner === null) {
      setInlineError({ kind: "choice", message: CHOICE_REQUIRED });
      return;
    }
    setInlineError(null);
    // `mutateAsync`, not `mutate(…, { onSuccess })`: the command's own
    // invalidation refetches the project, whose owner closes this dialog and
    // unmounts this form, and TanStack Query skips `mutate` callbacks of an
    // unmounted observer, so the success toast would be lost.
    let response: Awaited<ReturnType<typeof reassign.mutateAsync>>;
    try {
      response = await reassign.mutateAsync({
        projectId: project.id,
        ownerUserId: selectedOwner.id,
        expectedVersion: session.expectedVersion,
        idempotencyKey: session.idempotencyKey,
      });
    } catch (error) {
      // The command's error type, as the `mutate` callback received it before.
      const next = inlineErrorOf(error as ApiError);
      setInlineError(next);
      if (next.kind === "choice") {
        // Eligibility changed since the list loaded: show the current one.
        void queryClient.invalidateQueries({ queryKey: memberQueryKeys.directory() });
      }
      return;
    }
    queryClient.setQueryData(projectQueryKeys.detail(project.id), {
      ok: true as const,
      project: response.project,
    });
    toast.success("Accountable owner assigned.");
    onAssigned();
  }

  async function reload() {
    setReloading(true);
    try {
      const version = await reloadProject();
      if (version !== undefined) {
        setSession((current) => ({ ...current, expectedVersion: version }));
        setInlineError(null);
      }
    } finally {
      setReloading(false);
    }
  }

  const choiceError = inlineError?.kind === "choice" ? inlineError.message : null;
  const hasChoices = eligible.status === "ready" && eligible.owners.length > 0;

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      {eligible.status === "pending" ? (
        <ResponsiveDialogBody className="gap-4">
          <div data-slot="data-state" data-status="loading" aria-busy="true" className="flex flex-col gap-2">
            <span role="status" className="sr-only">
              Loading eligible owners…
            </span>
            {[0, 1, 2].map((index) => (
              <Skeleton key={index} aria-hidden="true" className="h-11 w-full animate-none" />
            ))}
          </div>
        </ResponsiveDialogBody>
      ) : eligible.status === "error" ? (
        <ResponsiveDialogBody className="gap-4">
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="font-medium text-foreground">Eligible owners could not be loaded.</p>
            <Button type="button" variant="outline" className={DIALOG_BUTTON} onClick={eligible.retry}>
              Retry
            </Button>
          </div>
        </ResponsiveDialogBody>
      ) : (
        <div
          role="group"
          aria-labelledby={legendId}
          aria-describedby={choiceError ? choiceErrorId : undefined}
          aria-invalid={choiceError ? true : undefined}
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 md:flex-initial"
        >
          <p id={legendId} className="shrink-0 font-medium text-foreground">
            New accountable owner
          </p>
          <ResponsiveDialogBody className="gap-2">
            {eligible.owners.length === 0 ? (
              <p className="text-text-secondary">No member is eligible to own this project.</p>
            ) : (
              eligible.owners.map((owner) => (
                <OwnerChoice
                  key={owner.id}
                  owner={owner}
                  checked={owner.id === selected}
                  disabled={reassign.isPending}
                  onSelect={() => {
                    setSelected(owner.id);
                    if (inlineError?.kind === "choice") setInlineError(null);
                  }}
                />
              ))
            )}
          </ResponsiveDialogBody>
          {choiceError ? (
            <p
              id={choiceErrorId}
              className={cn(
                "shrink-0 text-danger-text",
                hasChoices ? PINNED_FOOTER_RULE : PINNED_FOOTER_MOBILE_RULE,
              )}
            >
              {choiceError}
            </p>
          ) : null}
        </div>
      )}
      <ResponsiveDialogPinned rule={choiceError ? "none" : hasChoices ? "always" : "mobile"}>
        {inlineError?.kind === "conflict" ? (
          <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-border p-3">
            <p className="text-foreground">{CONFLICT_MESSAGE}</p>
            <Button
              type="button"
              variant="outline"
              className={DIALOG_BUTTON}
              onClick={() => void reload()}
              disabled={reloading}
            >
              {reloading ? "Reloading…" : "Reload project"}
            </Button>
          </div>
        ) : null}
        {inlineError?.kind === "form" ? (
          <p role="alert" className="text-danger-text">
            {inlineError.message}
          </p>
        ) : null}

        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="submit"
            className={DIALOG_BUTTON}
            disabled={reassign.isPending || eligible.status !== "ready" || inlineError?.kind === "conflict"}
          >
            {reassign.isPending ? "Assigning…" : "Assign owner"}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}

function OwnerChoice({
  owner,
  checked,
  disabled,
  onSelect,
}: {
  owner: EligibleOwner;
  checked: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  const detail =
    owner.role === "owner"
      ? formatRoleLabel("owner")
      : `${formatRoleLabel(owner.role)} · ${owner.sharedTeamNames.join(", ")}`;
  return (
    <label
      className={cn(
        "group flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-border px-3 py-2",
        "hover:bg-surface has-[:checked]:border-brand has-[:checked]:bg-soft-indigo",
        "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
        "has-[:disabled]:cursor-not-allowed has-[:disabled]:bg-muted has-[:disabled]:hover:bg-muted",
      )}
    >
      <input
        type="radio"
        name="accountable-owner"
        value={owner.id}
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
        className="size-4 shrink-0 accent-brand outline-none"
      />
      <span className="flex min-w-0 flex-col">
        <span className="font-medium break-words text-foreground group-has-[:disabled]:text-muted-foreground">{displayName(owner.name)}</span>
        <span className="break-words text-text-secondary group-has-[:disabled]:text-muted-foreground">{detail}</span>
      </span>
    </label>
  );
}
