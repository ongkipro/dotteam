import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DIALOG_FIELD, FieldError } from "../project-timeline/timeline-dialog";

// Labelled text field and section frame of the `UI-10` draft form
// (`ui.client-editor`, TASK-103): the error sits beside its field and is
// announced with it.

export function EditorField({
  id,
  label,
  value,
  onChange,
  error,
  hint,
  multiline = false,
  type,
  maxLength,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
  hint?: string;
  multiline?: boolean;
  type?: "date" | "url";
  maxLength?: number;
  disabled: boolean;
}) {
  const describedBy = [hint === undefined ? null : `${id}-hint`, error === undefined ? null : `${id}-error`]
    .filter((part) => part !== null)
    .join(" ");
  const props = {
    id,
    value,
    maxLength,
    disabled,
    "aria-invalid": error === undefined ? undefined : true,
    "aria-describedby": describedBy === "" ? undefined : describedBy,
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {multiline ? (
        <Textarea {...props} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <Input {...props} type={type} onChange={(event) => onChange(event.target.value)} className={DIALOG_FIELD} />
      )}
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="text-sm text-text-secondary">
          {hint}
        </p>
      )}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

export function EditorSection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-4 border-t border-border pt-6 first:border-t-0 first:pt-0">
      <div className="flex flex-col gap-1">
        <h3 id={id} className="text-base font-semibold text-foreground">
          {title}
        </h3>
        {description === undefined ? null : <p className="text-sm text-text-secondary">{description}</p>}
      </div>
      {children}
    </section>
  );
}
