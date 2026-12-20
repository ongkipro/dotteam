import { Copy } from "lucide-react";
import { useId, useRef, useState, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DIALOG_BUTTON } from "./member-dialog";

// A one-time invitation or recovery URL inside its dialog (TASK-047). The URL
// arrives as a prop from the dialog's own state and is rendered only here; it
// is never logged, stored or put into a query. The read-only field lets the
// owner select it when the clipboard is unavailable.

type CopyState = "idle" | "copied" | "failed";

export interface OneTimeLinkProps {
  /** Field label, for example "Invitation link". */
  label: string;
  url: string;
  /** What happens to the link next, shown under the field. */
  note: string;
  /** The Copy link button; the dialog focuses it when the link appears. */
  copyButtonRef?: Ref<HTMLButtonElement>;
}

export function OneTimeLink({ label, url, note, copyButtonRef }: OneTimeLinkProps) {
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const noteId = useId();

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }

  return (
    <div data-slot="one-time-link" className="grid gap-2">
      <Label htmlFor={inputId}>{label}</Label>
      <div className="flex flex-col gap-2 md:flex-row">
        <Input
          ref={inputRef}
          id={inputId}
          readOnly
          value={url}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={noteId}
          onFocus={(event) => event.currentTarget.select()}
          className="h-11 font-mono md:h-9"
        />
        <Button
          ref={copyButtonRef}
          type="button"
          variant="outline"
          className={DIALOG_BUTTON}
          onClick={() => void copy()}
        >
          <Copy aria-hidden="true" />
          {copyState === "copied" ? "Copied" : "Copy link"}
        </Button>
      </div>
      <p id={noteId} className="text-sm text-text-secondary">
        {note}
      </p>
      <p role="status" className="text-sm text-text-secondary empty:hidden">
        {copyState === "copied"
          ? "Link copied."
          : copyState === "failed"
            ? "The link could not be copied. Select it and copy it manually."
            : ""}
      </p>
    </div>
  );
}
