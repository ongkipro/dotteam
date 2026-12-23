import { PROJECT_REJECTION_REASONS, type ProjectDetail } from "@dotteam/shared/contracts/projects";
import { useState, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { ApiError } from "../../api/client";
import { FULL_SCREEN_BELOW_MD } from "./assign-owner-dialog";

// Shared frame of the UI-03 leader writes (`ui.project-overview`, TASK-092):
// health override, lifecycle and participating teams. Full screen below
// 768 px, centered from `md`; the body is mounted only while open, so each
// opening starts a new session with one Idempotency-Key, reused by every
// retry of that session. A `409` reloads the project and starts a new
// session on the version just loaded; a `422` stays inline with its reason or
// field errors, and the dialog keeps what was typed.

/** 44 px touch targets below 768 px; the contract's 36 px buttons from `md`. */
export const DIALOG_BUTTON = "h-11 md:h-9";
/** 44 px fields below 768 px with the 16 px mobile font; 36 px and 14 px from `md`. */
export const DIALOG_FIELD = "h-11 text-base md:h-9 md:text-sm";

/** Reloads the project detail (`409` recovery); resolves with the fresh project, if any. */
export type ReloadProject = () => Promise<ProjectDetail | undefined>;

export function OverviewDialog({
  open,
  onOpenChange,
  title,
  description,
  slot,
  returnFocus,
  pinnedFooter = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  /** `data-overview-dialog` of the content, for tests and evidence. */
  slot: string;
  /** Takes focus back when the dialog closes (it opens from state, not a Radix trigger). */
  returnFocus: () => void;
  /**
   * The content does not scroll as a whole: the child form scrolls its own
   * bounded body and keeps its errors and footer pinned below it.
   */
  pinnedFooter?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-overview-dialog={slot}
        // Cancel and Escape close it; the kit's 16 px corner X is below the 24 px target floor.
        showCloseButton={false}
        className={cn(FULL_SCREEN_BELOW_MD, pinnedFooter && "flex flex-col overflow-hidden")}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader className="text-start">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {open ? children : null}
      </DialogContent>
    </Dialog>
  );
}

/** One key per opened dialog; the Worker accepts `[A-Za-z0-9._:-]{1,128}`. */
function newIdempotencyKey(action: string): string {
  return `web-project-${action}:${crypto.randomUUID()}`;
}

export interface DialogSession {
  /** One per opened dialog, reused on every retry of the same submission. */
  idempotencyKey: string;
  /** The project version the dialog works on (refreshed only after a `409` reload). */
  expectedVersion: number;
}

/** The session of one opened dialog; `restart` follows a `409` reload. */
export function useDialogSession(action: string, version: number) {
  const [session, setSession] = useState<DialogSession>(() => ({
    idempotencyKey: newIdempotencyKey(action),
    expectedVersion: version,
  }));
  return {
    session,
    restart: (nextVersion: number) =>
      setSession({ idempotencyKey: newIdempotencyKey(action), expectedVersion: nextVersion }),
  };
}

export const CONFLICT_RELOADED_MESSAGE =
  "This project changed after you opened this dialog, so the latest version was loaded. Check it, then try again.";
const UNAVAILABLE_MESSAGE = "The change was not saved. Check your connection, then try again. Your entries are kept.";
const NOT_FOUND_MESSAGE = "This project is no longer available. It may have been removed, or your access changed.";

const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  [PROJECT_REJECTION_REASONS.transitionNotAllowed]:
    "This change does not apply to the project's current lifecycle. It may have changed since you opened this dialog.",
  [PROJECT_REJECTION_REASONS.ownerRequired]:
    "The project needs an accountable owner first: the current owner can no longer act.",
  [PROJECT_REJECTION_REASONS.briefRequired]: "Write a brief for the project before starting it.",
  [PROJECT_REJECTION_REASONS.deliverablesNotVerified]:
    "Not completed: every milestone of the current baseline must be verified first (Timeline tab).",
  [PROJECT_REJECTION_REASONS.projectClosed]: "The project is completed or canceled, so it cannot change.",
};

export type OverviewWriteError =
  | { kind: "conflict" }
  | { kind: "fields"; fields: Record<string, string>; message: string }
  | { kind: "refused"; reason: string | null; message: string };

/** How a failed write is shown: `409` reloads, `422` stays inline with its reason or fields. */
export function overviewWriteError(error: unknown, forbiddenMessage: string): OverviewWriteError {
  if (!(error instanceof ApiError)) return { kind: "refused", reason: null, message: UNAVAILABLE_MESSAGE };
  switch (error.code) {
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "conflict" };
    case "VALIDATION_FAILED": {
      const fields: Record<string, string> = {};
      for (const [field, messages] of Object.entries(error.fieldErrors)) {
        const message = messages?.[0];
        if (message !== undefined) fields[field] = message;
      }
      return { kind: "fields", fields, message: error.message };
    }
    case "TRANSITION_REJECTED":
      return {
        kind: "refused",
        reason: error.reason,
        message: (error.reason !== null ? REJECTION_MESSAGES[error.reason] : undefined) ?? error.message,
      };
    case "FORBIDDEN":
      return { kind: "refused", reason: null, message: forbiddenMessage };
    case "NOT_FOUND":
      return { kind: "refused", reason: null, message: NOT_FOUND_MESSAGE };
    default:
      return { kind: "refused", reason: null, message: UNAVAILABLE_MESSAGE };
  }
}

/**
 * Runs one write of a dialog session: `409` reloads the project, hands the fresh
 * detail to `onReloaded` (so the form shows what changed) and restarts the
 * session on the fresh version; when the reload itself fails, the dialog says
 * the change was not saved instead of claiming the latest version loaded. Any
 * other failure becomes the inline error.
 */
export function useOverviewWrite(
  action: string,
  project: ProjectDetail,
  reloadProject: ReloadProject,
  onReloaded?: (fresh: ProjectDetail) => void,
) {
  const { session, restart } = useDialogSession(action, project.version);
  const [error, setError] = useState<OverviewWriteError | null>(null);
  const [reloaded, setReloaded] = useState(false);

  async function run<Result>(write: (session: DialogSession) => Promise<Result>, forbiddenMessage: string) {
    setError(null);
    setReloaded(false);
    try {
      return { ok: true as const, result: await write(session) };
    } catch (caught) {
      const next = overviewWriteError(caught, forbiddenMessage);
      if (next.kind === "conflict") {
        const fresh = await reloadProject();
        if (fresh === undefined) {
          setError({ kind: "refused", reason: null, message: UNAVAILABLE_MESSAGE });
          return { ok: false as const };
        }
        onReloaded?.(fresh);
        restart(fresh.version);
        setReloaded(true);
      }
      setError(next);
      return { ok: false as const };
    }
  }

  return { session, error, reloaded, run, fieldError: (field: string) => (error?.kind === "fields" ? error.fields[field] : undefined) };
}

/** The inline outcome of a failed write; field errors show at their fields instead. */
export function WriteErrorAlert({
  error,
  reloaded,
  shownFields,
}: {
  error: OverviewWriteError | null;
  reloaded: boolean;
  /** Fields the dialog shows errors at; an error on any other field shows here. */
  shownFields: readonly string[];
}) {
  if (reloaded) {
    return (
      <Alert data-overview-alert="conflict" role="alert">
        <AlertTitle>Reloaded</AlertTitle>
        <AlertDescription>
          <p>{CONFLICT_RELOADED_MESSAGE}</p>
        </AlertDescription>
      </Alert>
    );
  }
  if (error === null || error.kind === "conflict") return null;
  const fields = error.kind === "fields" ? Object.keys(error.fields) : [];
  if (fields.length > 0 && fields.every((field) => shownFields.includes(field))) return null;
  const message = error.kind === "fields" ? (Object.values(error.fields)[0] ?? error.message) : error.message;
  return (
    <Alert variant="destructive" role="alert" data-overview-alert={error.kind === "refused" ? (error.reason ?? "refused") : "fields"}>
      <AlertTitle>Not saved</AlertTitle>
      <AlertDescription>
        <p data-slot="overview-error-message">{message}</p>
      </AlertDescription>
    </Alert>
  );
}

export function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message === undefined ? null : (
    <p id={id} data-slot="field-error" className="text-sm text-danger-text">
      {message}
    </p>
  );
}
