import {
  CLIENT_WITHDRAWAL_REASON_MAX_LENGTH,
  EXTERNAL_APPROVAL_CHANNELS,
  EXTERNAL_APPROVAL_EVIDENCE_MAX_LENGTH,
  EXTERNAL_APPROVAL_LABEL,
  EXTERNAL_APPROVAL_NOTE_MAX_LENGTH,
  EXTERNAL_APPROVER_NAME_MAX_LENGTH,
  type ClientPublicationSummary,
  type ExternalApprovalChannel,
} from "@dotteam/shared/contracts/client-journey";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { wibToday } from "@/components/execution/logic/due-date";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useRecordExternalApproval, useWithdrawClientPublication } from "../../api/client-publications";
import {
  DIALOG_BODY,
  DIALOG_BUTTON,
  DIALOG_FIELD,
  DIALOG_FORM,
  FieldError,
  focusFirstInvalid,
  PINNED_FOOTER_RULE,
  TimelineDialog,
  useDialogSession,
  WriteErrorAlert,
} from "../project-timeline/timeline-dialog";
import type { TimelineWriteError } from "../project-timeline/timeline-logic";
import { EditorField } from "./editor-field";
import { APPROVAL_CHANNEL_LABELS, dialogWriteError } from "./publication-rules";

// Withdraw and external-approval dialogs of the publication history
// (`ui.client-editor`, TASK-103, `B04-L2-06`, `B04-L2-10`). Both work at the
// journey version; a `409` reloads it and keeps what was typed.

/** What a withdrawal is about: a version, or one deliverable of it. */
export interface WithdrawTarget {
  publication: ClientPublicationSummary;
  deliverable: ClientPublicationSummary["deliverables"][number] | null;
}

interface DialogProps {
  projectId: string;
  journeyVersion: number;
  onOpenChange: (open: boolean) => void;
  /** Re-reads the journey after a `409`; resolves with its version now. */
  reloadVersion: () => Promise<number | null>;
  returnFocus: () => void;
}

const ALL = "whole-version";

function withdrawText({ publication, deliverable }: WithdrawTarget): { title: string; description: string } {
  if (deliverable !== null) {
    return {
      title: `Withdraw ${deliverable.title}`,
      description: `Clients can no longer open it from version ${publication.pubVersion}, and the page says it is no longer available. This cannot be undone.`,
    };
  }
  return {
    title: `Withdraw version ${publication.pubVersion}`,
    description:
      publication.status === "current"
        ? "Clients see no version until you publish again: no earlier version takes its place. This cannot be undone."
        : "This version leaves the release log clients see. This cannot be undone.",
  };
}

export function WithdrawDialog({ target, ...props }: DialogProps & { target: WithdrawTarget | null }) {
  return (
    <TimelineDialog
      open={target !== null}
      onOpenChange={props.onOpenChange}
      returnFocus={props.returnFocus}
      slot="withdraw-publication"
      {...(target === null ? { title: "Withdraw", description: "" } : withdrawText(target))}
    >
      {target === null ? null : <WithdrawForm target={target} {...props} />}
    </TimelineDialog>
  );
}

function WithdrawForm({ target, projectId, journeyVersion, reloadVersion, onOpenChange }: DialogProps & { target: WithdrawTarget }) {
  const id = useId();
  const withdraw = useWithdrawClientPublication();
  const { session, restart } = useDialogSession("client-withdraw", journeyVersion);
  const [reason, setReason] = useState("");
  const [fieldError, setFieldError] = useState<string>();
  const [error, setError] = useState<TimelineWriteError | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const { publication, deliverable } = target;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (withdraw.isPending) return;
    setError(null);
    setReloaded(false);
    if (reason.trim() === "") {
      setFieldError("Enter a reason.");
      focusFirstInvalid(form);
      return;
    }
    try {
      await withdraw.mutateAsync({
        projectId,
        publicationId: publication.id,
        assetId: deliverable?.assetId ?? null,
        input: { expectedVersion: session.expectedVersion, reason: reason.trim() },
        idempotencyKey: session.idempotencyKey,
      });
    } catch (caught) {
      const next = dialogWriteError(caught);
      if (next.kind === "conflict") {
        restart((await reloadVersion()) ?? session.expectedVersion);
        setReloaded(true);
      } else if (next.kind === "fields" && next.fields.reason !== undefined) {
        setFieldError(next.fields.reason);
        focusFirstInvalid(form);
      } else {
        setError(next);
      }
      return;
    }
    toast.success(deliverable === null ? `Version ${publication.pubVersion} withdrawn.` : `${deliverable.title} withdrawn.`);
    onOpenChange(false);
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <div data-slot="timeline-dialog-body" className={`${DIALOG_BODY} gap-4`}>
        <EditorField
          id={`${id}-reason`}
          label="Reason"
          multiline
          value={reason}
          maxLength={CLIENT_WITHDRAWAL_REASON_MAX_LENGTH}
          disabled={withdraw.isPending}
          error={fieldError}
          hint="Kept in the history. Clients do not see it."
          onChange={(value) => {
            setReason(value);
            setFieldError(undefined);
          }}
        />
      </div>
      <div data-slot="timeline-dialog-pinned" className="flex flex-col gap-4">
        <WriteErrorAlert error={error} reloaded={reloaded} />
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" variant="destructive" className={DIALOG_BUTTON} disabled={withdraw.isPending}>
            {withdraw.isPending ? "Withdrawing…" : deliverable === null ? "Withdraw version" : "Withdraw deliverable"}
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}

export function ApprovalDialog({ publication, ...props }: DialogProps & { publication: ClientPublicationSummary | null }) {
  return (
    <TimelineDialog
      open={publication !== null}
      onOpenChange={props.onOpenChange}
      returnFocus={props.returnFocus}
      slot="record-approval"
      title={EXTERNAL_APPROVAL_LABEL}
      description={`Record an approval the client gave outside dotteam for version ${publication?.pubVersion ?? ""}. It is your record, not a verified client action, and it cannot be changed later.`}
    >
      {publication === null ? null : <ApprovalForm publication={publication} {...props} />}
    </TimelineDialog>
  );
}

type ApprovalField = "approverName" | "channel" | "evidenceReference" | "approvedOn" | "note" | "assetId";
const APPROVAL_FIELDS: readonly string[] = [
  "approverName",
  "channel",
  "evidenceReference",
  "approvedOn",
  "note",
  "assetId",
] satisfies ApprovalField[];

function ApprovalForm({
  publication,
  projectId,
  journeyVersion,
  reloadVersion,
  onOpenChange,
}: DialogProps & { publication: ClientPublicationSummary }) {
  const id = useId();
  const record = useRecordExternalApproval();
  const { session, restart } = useDialogSession("client-approval", journeyVersion);
  const [values, setValues] = useState({
    approverName: "",
    channel: "",
    evidenceReference: "",
    approvedOn: wibToday(),
    note: "",
    assetId: ALL,
  });
  const [errors, setErrors] = useState<Partial<Record<ApprovalField, string>>>({});
  const [error, setError] = useState<TimelineWriteError | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const disabled = record.isPending;

  function change(field: ApprovalField, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (disabled) return;
    setError(null);
    setReloaded(false);
    const local: typeof errors = {};
    if (values.approverName.trim() === "") local.approverName = "Enter who approved.";
    if (values.channel === "") local.channel = "Choose how it was approved.";
    if (values.evidenceReference.trim() === "") local.evidenceReference = "Enter an evidence reference.";
    if (values.approvedOn === "") local.approvedOn = "Choose the approval date.";
    setErrors(local);
    if (Object.keys(local).length > 0) {
      focusFirstInvalid(form);
      return;
    }
    const note = values.note.trim();
    try {
      await record.mutateAsync({
        projectId,
        publicationId: publication.id,
        input: {
          expectedVersion: session.expectedVersion,
          approverName: values.approverName.trim(),
          channel: values.channel as ExternalApprovalChannel,
          evidenceReference: values.evidenceReference.trim(),
          approvedOn: values.approvedOn,
          ...(note === "" ? {} : { note }),
          ...(values.assetId === ALL ? {} : { assetId: values.assetId }),
        },
        idempotencyKey: session.idempotencyKey,
      });
    } catch (caught) {
      const next = dialogWriteError(caught);
      if (next.kind === "conflict") {
        restart((await reloadVersion()) ?? session.expectedVersion);
        setReloaded(true);
      } else if (next.kind === "fields" && Object.keys(next.fields).every((field) => APPROVAL_FIELDS.includes(field))) {
        setErrors(next.fields);
        focusFirstInvalid(form);
      } else {
        setError(next);
      }
      return;
    }
    toast.success(`Approval recorded for version ${publication.pubVersion}.`);
    onOpenChange(false);
  }

  const field = (
    name: "approverName" | "evidenceReference" | "approvedOn" | "note",
    label: string,
    props: { multiline?: boolean; type?: "date"; maxLength?: number; hint?: string } = {},
  ) => (
    <EditorField
      id={`${id}-${name}`}
      label={label}
      value={values[name]}
      disabled={disabled}
      error={errors[name]}
      onChange={(value) => change(name, value)}
      {...props}
    />
  );

  const choice = (
    name: "channel" | "assetId",
    label: string,
    options: readonly { value: string; label: string }[],
    placeholder?: string,
  ) => (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={`${id}-${name}`}>{label}</Label>
      <Select value={values[name]} disabled={disabled} onValueChange={(value) => change(name, value)}>
        <SelectTrigger
          id={`${id}-${name}`}
          aria-invalid={errors[name] === undefined ? undefined : true}
          aria-describedby={errors[name] === undefined ? undefined : `${id}-${name}-error`}
          className={`${DIALOG_FIELD} w-full min-w-0 data-[size=default]:h-11 md:data-[size=default]:h-9`}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent className="max-w-[calc(100vw-2rem)]">
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} className="min-h-11 md:min-h-8">
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldError id={`${id}-${name}-error`} message={errors[name]} />
    </div>
  );

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <div data-slot="timeline-dialog-body" className={`${DIALOG_BODY} gap-4`}>
        {field("approverName", "Approved by", { maxLength: EXTERNAL_APPROVER_NAME_MAX_LENGTH })}
        <div className="grid gap-4 md:grid-cols-2">
          {choice(
            "channel",
            "Channel",
            EXTERNAL_APPROVAL_CHANNELS.map((value) => ({ value, label: APPROVAL_CHANNEL_LABELS[value] })),
            "Choose a channel",
          )}
          {field("approvedOn", "Approved on (WIB)", { type: "date" })}
        </div>
        {field("evidenceReference", "Evidence reference", {
          maxLength: EXTERNAL_APPROVAL_EVIDENCE_MAX_LENGTH,
          hint: "Where the approval can be found, for example the message date and chat name.",
        })}
        {publication.deliverables.length === 0
          ? null
          : choice("assetId", "Applies to", [
              { value: ALL, label: "The whole version" },
              ...publication.deliverables.map((deliverable) => ({ value: deliverable.assetId, label: deliverable.title })),
            ])}
        {field("note", "Note (optional)", { multiline: true, maxLength: EXTERNAL_APPROVAL_NOTE_MAX_LENGTH })}
      </div>
      <div data-slot="timeline-dialog-pinned" className={`flex flex-col gap-4 ${PINNED_FOOTER_RULE}`}>
        <WriteErrorAlert error={error} reloaded={reloaded} />
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" className={DIALOG_BUTTON} disabled={disabled}>
            {disabled ? "Recording…" : "Record approval"}
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}
