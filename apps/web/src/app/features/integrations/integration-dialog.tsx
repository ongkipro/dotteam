import { AlertCircle, Check, Copy } from "lucide-react";
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode, type Ref, type RefObject } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  responsiveDialogClass,
  ResponsiveDialogBody as BaseResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "@/components/ui/responsive-dialog";
import { cn } from "@/lib/utils";
import { splitRepoFullName } from "./integration-logic";

// Shared dialog frame and one-time secret field for Integrations (`ui.integrations`,
// TASK-130). Built on `ui/responsive-dialog` so every dialog stays full screen
// below 768 px with only the body scrolling and errors/footer pinned.
// Explicit `showCloseButton={true}` keeps the accessible corner Close button
// enabled while preserving `tests/unit/ui-primitives-dialog-close.test.ts`.
// `ResponsiveDialogBody` adds `relative` so hidden Radix Select/Checkbox bubble
// inputs stay inside the scroll body, and `overflow-clip` on `DialogContent`
// guarantees the outer dialog frame can never scroll (`D1`).

export { DIALOG_BUTTON, DIALOG_FORM, ResponsiveDialogPinned };

export function ResponsiveDialogBody({
  className,
  ...props
}: ComponentProps<typeof BaseResponsiveDialogBody>) {
  return <BaseResponsiveDialogBody className={cn("relative", className)} {...props} />;
}

export interface IntegrationDialogProps {
  title: string;
  description: ReactNode;
  slot: string;
  wide?: boolean;
  /** While true, closing (button, Escape, overlay) is blocked so a one-time secret is not lost mid-flight. */
  busy?: boolean;
  returnFocusRef: RefObject<HTMLElement | null>;
  /** Fallback element (for example the section heading) when the trigger left the DOM or became disabled. */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onOpenAutoFocus?: (event: Event) => void;
  onClose: () => void;
  children: ReactNode;
}

export function IntegrationDialog({
  title,
  description,
  slot,
  wide = false,
  busy = false,
  returnFocusRef,
  fallbackFocusRef,
  onOpenAutoFocus,
  onClose,
  children,
}: IntegrationDialogProps) {
  function attemptClose() {
    if (!busy) onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) attemptClose();
      }}
    >
      <DialogContent
        data-integration-dialog={slot}
        showCloseButton={true}
        className={responsiveDialogClass({ wide, className: "overflow-clip" })}
        onOpenAutoFocus={onOpenAutoFocus}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (busy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef.current;
          const usable = target?.isConnected === true && !target.matches(":disabled");
          const next = usable ? target : fallbackFocusRef?.current;
          if (next?.isConnected) {
            event.preventDefault();
            next.focus();
          }
        }}
      >
        <DialogHeader className="text-start">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-text-secondary">{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Renders `owner/repository` breaking after `/` first (`<wbr>`), and inside a
 * word only when that segment alone does not fit.
 */
export function RepoFullName({ name, className }: { name: string; className?: string }) {
  const parts = splitRepoFullName(name);
  return (
    <code className={cn("font-mono break-words [overflow-wrap:anywhere]", className)}>
      {parts ? (
        <>
          {parts.owner}/<wbr />
          {parts.repo}
        </>
      ) : (
        name
      )}
    </code>
  );
}

/** Inline field error placed directly under its control. */
export function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-sm text-danger-text">
      {message}
    </p>
  );
}

/** Destructive alert for command refusals, conflicts and failures inside a pinned footer. */
export function IntegrationAlert({
  title,
  message,
  action,
  slot = "integration-error",
}: {
  title: string;
  message: string;
  action?: ReactNode;
  slot?: string;
}) {
  return (
    <Alert variant="destructive" data-slot={slot}>
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{message}</p>
        {action ? <div className="pt-2">{action}</div> : null}
      </AlertDescription>
    </Alert>
  );
}

type CopyState = "idle" | "copied" | "failed";

const COPY_RESET_MS = 2_500;

/**
 * One-time token, webhook URL or webhook secret field. Renders the full value
 * wrapped inside a selectable read-only mono block (never truncated) so a
 * partial value can never look complete. Value lives only in the parent
 * dialog's state and is wiped on close or unmount.
 */
export function OneTimeSecretField({
  label,
  value,
  copyLabel,
  copiedLabel = "Copied",
  note,
  copyButtonRef,
  slot,
}: {
  label: string;
  value: string;
  copyLabel: string;
  copiedLabel?: string;
  note: string;
  copyButtonRef?: Ref<HTMLButtonElement>;
  slot: string;
}) {
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const valueRef = useRef<HTMLDivElement>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const labelId = useId();
  const noteId = useId();

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  function selectAll() {
    const node = valueRef.current;
    if (!node) return;
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  async function copy() {
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopyState("copied");
      resetTimerRef.current = setTimeout(() => {
        setCopyState("idle");
        resetTimerRef.current = null;
      }, COPY_RESET_MS);
    } catch {
      setCopyState("failed");
      valueRef.current?.focus();
      selectAll();
    }
  }

  return (
    <div data-slot={slot} className="grid gap-2">
      <p id={labelId} className="text-sm leading-none font-medium text-foreground">
        {label}
      </p>
      <div className="flex flex-col gap-2 md:flex-row md:items-start">
        <div
          ref={valueRef}
          role="textbox"
          aria-readonly="true"
          aria-labelledby={labelId}
          aria-describedby={noteId}
          tabIndex={0}
          onFocus={selectAll}
          onClick={selectAll}
          className="min-w-0 flex-1 rounded-md border border-border bg-surface px-3 py-2 font-mono text-base break-all select-all text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
        >
          {value}
        </div>
        <Button
          ref={copyButtonRef}
          type="button"
          variant="outline"
          className={cn(DIALOG_BUTTON, "shrink-0")}
          onClick={() => void copy()}
        >
          {copyState === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copyState === "copied" ? copiedLabel : copyLabel}
        </Button>
      </div>
      <p id={noteId} className="text-sm text-text-secondary">
        {note}
      </p>
      <p
        role="status"
        className={copyState === "failed" ? "text-sm text-danger-text" : "sr-only"}
      >
        {copyState === "copied"
          ? `${label} copied.`
          : copyState === "failed"
            ? `${label} could not be copied. Select it and copy it manually.`
            : ""}
      </p>
    </div>
  );
}
