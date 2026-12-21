import {
  TASK_EVIDENCE_LABEL_MAX_LENGTH,
  TASK_EVIDENCE_URL_MAX_LENGTH,
  type TaskDetail,
  type TaskEvidenceItem,
} from "@dotteam/shared/contracts/tasks";
import { FileText, Link2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { personName } from "@/components/execution/logic/task-labels";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ApiError } from "../../api/client";
import { useAddTaskEvidence, useTask, useWithdrawTaskEvidence } from "../../api/tasks";
import { formatWibInstant } from "../../lib/format";
import {
  EVIDENCE_FILE_ACCEPT,
  evidenceFileProblem,
  uploadEvidenceFile,
  uploadFailureMessage,
} from "./evidence-upload";
import { HandledCommandError, TaskCommandDialog, TOUCH_BUTTON } from "./task-command-dialog";
import {
  commandFailureOf,
  fileTypeLabel,
  formatByteSize,
  lockedItemsNote,
  urlHost,
  type TaskItemRights,
} from "./task-detail-model";

// UI-06 evidence (`ui.task-detail`, DEC-022, `B02-L2-08`): append-only rows
// with filename, size and type, or the URL host; withdrawn rows stay in the
// history. Add a link, upload a file (`POST /api/v1/files`, then linked; a
// failed upload is never listed) and withdraw with confirmation.

function EvidenceMeta({ item }: { item: TaskEvidenceItem }) {
  if (item.kind === "external_url") {
    return <span data-evidence-host="">{item.url === null ? "Link" : urlHost(item.url)}</span>;
  }
  if (item.file === null) return <span>File</span>;
  return (
    <span data-evidence-file-meta="">
      {fileTypeLabel(item.file.contentType)} · {formatByteSize(item.file.byteSize)}
      {item.file.deleted ? " · File deleted" : ""}
    </span>
  );
}

function evidenceName(item: TaskEvidenceItem): string {
  if (item.label.trim() !== "") return item.label;
  if (item.kind === "file_revision" && item.file !== null) return item.file.filename;
  return item.url ?? "Evidence";
}

function EvidenceName({ item }: { item: TaskEvidenceItem }) {
  const name = evidenceName(item);
  // At least 24 px tall (WCAG 2.5.8 target size); it is a block-level row link, not inline text.
  const className =
    "inline-flex min-h-6 items-center self-start rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring [overflow-wrap:anywhere]";
  if (item.withdrawnAt !== null) {
    return <span className="font-medium text-text-secondary line-through [overflow-wrap:anywhere]">{name}</span>;
  }
  if (item.kind === "external_url" && item.url !== null) {
    return (
      <a href={item.url} target="_blank" rel="noopener noreferrer nofollow" className={className}>
        {name}
      </a>
    );
  }
  if (item.kind === "file_revision" && item.file !== null && !item.file.deleted) {
    return (
      <a
        href={`/files/${encodeURIComponent(item.file.fileId)}/revisions/${encodeURIComponent(item.file.revisionId)}`}
        download={item.file.filename}
        className={className}
      >
        {name}
      </a>
    );
  }
  return <span className="font-medium text-foreground [overflow-wrap:anywhere]">{name}</span>;
}

function EvidenceIcon({ item }: { item: TaskEvidenceItem }) {
  const Icon = item.kind === "external_url" ? Link2 : FileText;
  return <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-text-muted" />;
}

/** Compact evidence list (the Submit for review dialog). */
export function EvidenceSummary({ items }: { items: readonly TaskEvidenceItem[] }) {
  if (items.length === 0) {
    return <p className="text-sm text-text-secondary">No ready evidence yet.</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {items.map((item) => (
        <li key={item.id} data-evidence-id={item.id} className="flex items-start gap-2 text-sm">
          <EvidenceIcon item={item} />
          <span className="flex min-w-0 flex-col">
            <span className="font-medium text-foreground [overflow-wrap:anywhere]">{evidenceName(item)}</span>
            <span className="text-text-secondary">
              <EvidenceMeta item={item} />
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function TaskEvidenceSection({
  task,
  rights,
  focusFallback,
}: {
  task: TaskDetail;
  rights: TaskItemRights;
  /** Takes focus when the control that opened a dialog is gone. */
  focusFallback: () => void;
}) {
  const [dialog, setDialog] = useState<"link" | "upload" | null>(null);
  const [withdrawing, setWithdrawing] = useState<TaskEvidenceItem | null>(null);
  const linkButton = useRef<HTMLButtonElement>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** The Withdraw button that opened the confirmation. */
  const lastTrigger = useRef<HTMLElement | null>(null);
  const locked = lockedItemsNote(task);

  function focusOr(element: HTMLElement | null) {
    if (element?.isConnected) element.focus();
    else if (headingRef.current) headingRef.current.focus();
    else focusFallback();
  }

  return (
    <section aria-labelledby={`${task.id}-evidence`} data-task-section="evidence" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${task.id}-evidence`} ref={headingRef} tabIndex={-1} className="text-base font-semibold text-foreground outline-none">
          Evidence
        </h2>
        {rights.addEvidence ? (
          <div className="flex flex-wrap gap-2">
            <Button ref={linkButton} type="button" variant="outline" className={TOUCH_BUTTON} onClick={() => setDialog("link")}>
              Add link
            </Button>
            <Button ref={uploadButton} type="button" variant="outline" className={TOUCH_BUTTON} onClick={() => setDialog("upload")}>
              Upload file
            </Button>
          </div>
        ) : null}
      </div>
      {task.evidence.length === 0 ? (
        <p data-evidence-empty="" className="text-sm text-text-secondary">
          No evidence yet. A task needs at least one evidence link or file before it can be submitted for review.
        </p>
      ) : (
        <ul data-evidence-list="" className="flex flex-col divide-y divide-border rounded-md border border-border">
          {task.evidence.map((item) => (
            <li
              key={item.id}
              data-evidence-id={item.id}
              data-evidence-withdrawn={item.withdrawnAt === null ? undefined : ""}
              className="flex flex-wrap items-start gap-3 p-3"
            >
              <EvidenceIcon item={item} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
                <EvidenceName item={item} />
                <span className="text-text-secondary">
                  <EvidenceMeta item={item} />
                </span>
                <span className="text-xs text-text-secondary">
                  Added by {personName(item.addedBy.name)} ·{" "}
                  <time dateTime={item.createdAt}>{formatWibInstant(item.createdAt)}</time>
                  {item.withdrawnAt !== null ? (
                    <>
                      {" · "}
                      <span className="font-medium text-foreground">Withdrawn</span>{" "}
                      <time dateTime={item.withdrawnAt}>{formatWibInstant(item.withdrawnAt)}</time>
                    </>
                  ) : null}
                </span>
              </div>
              {rights.withdrawEvidence(item) ? (
                <Button
                  type="button"
                  variant="ghost"
                  className={TOUCH_BUTTON}
                  aria-label={`Withdraw ${evidenceName(item)}`}
                  onClick={(event) => {
                    lastTrigger.current = event.currentTarget;
                    setWithdrawing(item);
                  }}
                >
                  Withdraw
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {locked !== null ? <p className="text-sm text-text-secondary">{locked}</p> : null}
      {rights.addEvidence ? (
        <>
          <AddLinkDialog
            task={task}
            open={dialog === "link"}
            onOpenChange={(open) => setDialog(open ? "link" : null)}
            returnFocus={() => focusOr(linkButton.current)}
          />
          <UploadFileDialog
            task={task}
            open={dialog === "upload"}
            onOpenChange={(open) => setDialog(open ? "upload" : null)}
            returnFocus={() => focusOr(uploadButton.current)}
          />
        </>
      ) : null}
      <WithdrawEvidenceDialog
        task={task}
        item={withdrawing}
        onClose={() => setWithdrawing(null)}
        returnFocus={() => focusOr(lastTrigger.current)}
      />
    </section>
  );
}

function AddLinkDialog({
  task,
  open,
  onOpenChange,
  returnFocus,
}: {
  task: TaskDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
}) {
  const addEvidence = useAddTaskEvidence();
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const urlId = useId();
  const labelId = useId();
  const urlErrorId = useId();

  return (
    <TaskCommandDialog
      name="add-link"
      task={task}
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setUrl("");
          setLabel("");
          setUrlError(null);
        }
        onOpenChange(next);
      }}
      title="Add evidence link"
      description="A link to the deliverable, for example a pull request or a shared document."
      submitLabel="Add link"
      pendingLabel="Adding…"
      returnFocus={returnFocus}
      fieldNames={["url"]}
      validate={() => {
        if (url.trim() === "") {
          setUrlError("Enter an http or https URL.");
          return false;
        }
        setUrlError(null);
        return true;
      }}
      run={async (session) => {
        await addEvidence.mutateAsync({
          taskId: session.task.id,
          idempotencyKey: session.idempotencyKey,
          input: {
            kind: "external_url",
            url: url.trim(),
            ...(label.trim() === "" ? {} : { label: label.trim() }),
          },
        });
        toast.success("Evidence link added.");
      }}
    >
      {({ failure, pending }) => {
        const message = urlError ?? (failure?.kind === "field" && failure.field === "url" ? failure.message : null);
        return (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={urlId}>URL</Label>
              <Input
                id={urlId}
                type="url"
                inputMode="url"
                autoComplete="off"
                placeholder="https://"
                value={url}
                maxLength={TASK_EVIDENCE_URL_MAX_LENGTH}
                disabled={pending}
                aria-invalid={message !== null ? true : undefined}
                aria-describedby={message !== null ? urlErrorId : undefined}
                onChange={(event) => {
                  setUrl(event.target.value);
                  if (urlError !== null) setUrlError(null);
                }}
                className="h-11 md:h-9"
              />
              {message !== null ? (
                <p id={urlErrorId} className="text-sm text-danger-text">
                  {message}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={labelId}>Label (optional)</Label>
              <Input
                id={labelId}
                value={label}
                maxLength={TASK_EVIDENCE_LABEL_MAX_LENGTH}
                disabled={pending}
                onChange={(event) => setLabel(event.target.value)}
                className="h-11 md:h-9"
              />
            </div>
          </>
        );
      }}
    </TaskCommandDialog>
  );
}

function UploadFileDialog({
  task,
  open,
  onOpenChange,
  returnFocus,
}: {
  task: TaskDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
}) {
  const addEvidence = useAddTaskEvidence();
  const [file, setFile] = useState<File | null>(null);
  /** Changes with each chosen file, so a new file never replays another file's upload key. */
  const [fileAttempt, setFileAttempt] = useState(0);
  const [uploaded, setUploaded] = useState<{ file: File; revisionId: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const fileId = useId();
  const labelId = useId();
  const fileErrorId = useId();

  function reset() {
    setFile(null);
    setUploaded(null);
    setFileError(null);
    setLabel("");
  }

  return (
    <TaskCommandDialog
      name="upload-file"
      task={task}
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      title="Upload evidence file"
      description="PDF, PNG, JPEG or WebP, up to 25 MB. The file is listed only after it is uploaded and linked."
      submitLabel="Upload and add"
      pendingLabel="Uploading…"
      returnFocus={returnFocus}
      fieldNames={["fileRevisionId"]}
      validate={() => {
        if (file === null) {
          setFileError("Choose a file.");
          return false;
        }
        const problem = evidenceFileProblem(file);
        setFileError(problem);
        return problem === null;
      }}
      run={async (session) => {
        if (file === null) return;
        let revisionId = uploaded?.file === file ? uploaded.revisionId : null;
        if (revisionId === null) {
          try {
            ({ revisionId } = await uploadEvidenceFile(file, `${session.idempotencyKey}.upload.${fileAttempt}`));
          } catch (error) {
            // Shown on the file field; nothing is linked or listed.
            setFileError(uploadFailureMessage(error));
            throw new HandledCommandError();
          }
          setUploaded({ file, revisionId });
        }
        await addEvidence.mutateAsync({
          taskId: session.task.id,
          idempotencyKey: session.idempotencyKey,
          input: {
            kind: "file_revision",
            fileRevisionId: revisionId,
            ...(label.trim() === "" ? {} : { label: label.trim() }),
          },
        });
        toast.success("Evidence file added.");
      }}
    >
      {({ failure, pending }) => {
        const message =
          fileError ?? (failure?.kind === "field" && failure.field === "fileRevisionId" ? failure.message : null);
        return (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fileId}>File</Label>
              <Input
                id={fileId}
                type="file"
                accept={EVIDENCE_FILE_ACCEPT}
                disabled={pending}
                aria-invalid={message !== null ? true : undefined}
                aria-describedby={message !== null ? fileErrorId : undefined}
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setFileAttempt((attempt) => attempt + 1);
                  setFileError(null);
                }}
                className="h-11 md:h-9"
              />
              {message !== null ? (
                <p id={fileErrorId} role="alert" data-upload-error="" className="text-sm text-danger-text">
                  {message}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={labelId}>Label (optional)</Label>
              <Input
                id={labelId}
                value={label}
                maxLength={TASK_EVIDENCE_LABEL_MAX_LENGTH}
                disabled={pending}
                onChange={(event) => setLabel(event.target.value)}
                className="h-11 md:h-9"
              />
            </div>
          </>
        );
      }}
    </TaskCommandDialog>
  );
}

function WithdrawEvidenceDialog({
  task,
  item,
  onClose,
  returnFocus,
}: {
  task: TaskDetail;
  item: TaskEvidenceItem | null;
  onClose: () => void;
  returnFocus: () => void;
}) {
  return (
    <AlertDialog open={item !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogContent
        data-task-dialog="withdraw-evidence"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <AlertDialogHeader className="text-start">
          <AlertDialogTitle>Withdraw this evidence?</AlertDialogTitle>
          <AlertDialogDescription>
            {item === null ? "" : `“${evidenceName(item)}” stays in the history marked Withdrawn and no longer counts for review.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {item !== null ? <WithdrawForm task={task} item={item} onDone={onClose} /> : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}

function WithdrawForm({ task, item, onDone }: { task: TaskDetail; item: TaskEvidenceItem; onDone: () => void }) {
  const withdraw = useWithdrawTaskEvidence();
  const taskQuery = useTask(task.id);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState<string | null>(null);

  async function confirm() {
    setMessage(null);
    try {
      await withdraw.mutateAsync({
        taskId: task.id,
        evidenceId: item.id,
        idempotencyKey,
        input: { expectedVersion: item.version },
      });
    } catch (error) {
      const failure = commandFailureOf(error as ApiError);
      if (failure.kind === "conflict") {
        // The list behind the dialog shows the reloaded evidence.
        void taskQuery.refetch();
      }
      setMessage(
        failure.kind === "conflict"
          ? "This evidence changed after you opened this dialog. The task has been reloaded; close this dialog to see the current list."
          : failure.kind === "not-found"
            ? "This task is not available any more."
            : failure.message,
      );
      return;
    }
    toast.success("Evidence withdrawn.");
    onDone();
  }

  return (
    <>
      {message !== null ? (
        <p role="alert" className="text-danger-text">
          {message}
        </p>
      ) : null}
      <AlertDialogFooter className="gap-2">
        <AlertDialogCancel className={TOUCH_BUTTON}>Keep evidence</AlertDialogCancel>
        <Button
          type="button"
          variant="destructive"
          className={TOUCH_BUTTON}
          disabled={withdraw.isPending}
          onClick={() => void confirm()}
        >
          {withdraw.isPending ? "Withdrawing…" : "Withdraw"}
        </Button>
      </AlertDialogFooter>
    </>
  );
}
