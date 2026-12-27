import {
  TASK_EVIDENCE_LABEL_MAX_LENGTH,
  TASK_EVIDENCE_URL_MAX_LENGTH,
  type TaskDetail,
  type TaskEvidenceItem,
} from "@dotteam/shared/contracts/tasks";
import { ChevronRight, FileText, Link2 } from "lucide-react";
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
import { useAcceptTaskEvidence, useAddTaskEvidence, useTask, useWithdrawTaskEvidence } from "../../api/tasks";
import { formatWibInstant } from "../../lib/format";
import {
  EVIDENCE_FILE_ACCEPT,
  evidenceFileProblem,
  uploadEvidenceFile,
  uploadFailureMessage,
} from "./evidence-upload";
import { GithubEvidenceLink, GithubEvidenceSource, GithubStateBadge } from "./github-evidence";
import { HandledCommandError, TaskCommandDialog, TOUCH_BUTTON } from "./task-command-dialog";
import {
  commandFailureOf,
  earlierUpdatesLabel,
  evidenceEntries,
  fileTypeLabel,
  formatByteSize,
  lockedItemsNote,
  urlHost,
  type TaskItemRights,
} from "./task-detail-model";

// UI-06 evidence (`ui.task-detail`, DEC-022, `B02-L2-08`): append-only rows
// with filename, size and type, or the URL host; withdrawn rows stay in the
// history. Add a link, upload a file (`POST /api/v1/files`, then linked; a
// failed upload is never listed) and withdraw with confirmation. Evidence
// from GitHub (TASK-129, `B05-L2-04`) shows its source and state, and stays a
// candidate until a person accepts it with a confirmation; one pull request
// or check shows its latest state and keeps the earlier ones below it.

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
  // A row link of 44 px below 768 px (its padding reaches into the row's), 24 px from there.
  const className =
    "inline-flex min-h-6 items-center self-start max-md:-mt-3 max-md:min-h-11 max-md:py-3 rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring [overflow-wrap:anywhere]";
  if (item.withdrawnAt !== null) {
    return <span className="font-medium text-text-secondary line-through [overflow-wrap:anywhere]">{name}</span>;
  }
  if (item.provenance !== undefined) {
    return <GithubEvidenceLink provenance={item.provenance} name={name} className={className} />;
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

type EvidenceAction = "withdraw" | "accept";

function evidenceRowData(item: TaskEvidenceItem) {
  return {
    "data-evidence-id": item.id,
    "data-evidence-withdrawn": item.withdrawnAt === null ? undefined : "",
  };
}

/** One evidence row: what it is, who added or reported it, and what the viewer may do with it. */
function EvidenceRow({
  item,
  rights,
  onAction,
}: {
  item: TaskEvidenceItem;
  rights: TaskItemRights;
  onAction: (action: EvidenceAction, item: TaskEvidenceItem, trigger: HTMLElement) => void;
}) {
  const { provenance } = item;
  const canAccept = rights.acceptEvidence(item);
  const canWithdraw = rights.withdrawEvidence(item);
  return (
    <div className="flex flex-wrap items-start gap-3">
      <EvidenceIcon item={item} />
      <div className="flex min-w-0 flex-1 basis-52 flex-col gap-0.5 text-sm">
        <EvidenceName item={item} />
        {provenance === undefined ? (
          <span className="text-text-secondary">
            <EvidenceMeta item={item} />
          </span>
        ) : (
          <GithubEvidenceSource provenance={provenance} withdrawn={item.withdrawnAt !== null} />
        )}
        {provenance === undefined || item.withdrawnAt !== null ? (
          <span className="text-xs text-text-secondary">
            {provenance === undefined ? (
              <>
                Added by {personName(item.addedBy.name)} ·{" "}
                <time dateTime={item.createdAt}>{formatWibInstant(item.createdAt)}</time>
              </>
            ) : null}
            {item.withdrawnAt !== null ? (
              <>
                {provenance === undefined ? " · " : null}
                <span className="font-medium text-foreground">Withdrawn</span>{" "}
                <time dateTime={item.withdrawnAt}>{formatWibInstant(item.withdrawnAt)}</time>
              </>
            ) : null}
          </span>
        ) : null}
      </div>
      {canAccept || canWithdraw ? (
        <div className="flex flex-wrap gap-2">
          {canAccept ? (
            <Button
              type="button"
              variant="outline"
              className={TOUCH_BUTTON}
              aria-label={`Accept as evidence: ${evidenceName(item)}`}
              onClick={(event) => onAction("accept", item, event.currentTarget)}
            >
              Accept as evidence
            </Button>
          ) : null}
          {canWithdraw ? (
            <Button
              type="button"
              variant="ghost"
              className={TOUCH_BUTTON}
              aria-label={`Withdraw ${evidenceName(item)}`}
              onClick={(event) => onAction("withdraw", item, event.currentTarget)}
            >
              Withdraw
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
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
  const [confirming, setConfirming] = useState<{ action: EvidenceAction; item: TaskEvidenceItem } | null>(null);
  const linkButton = useRef<HTMLButtonElement>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** The Withdraw or Accept button that opened the confirmation. */
  const lastTrigger = useRef<HTMLElement | null>(null);
  const locked = lockedItemsNote(task);

  function focusOr(element: HTMLElement | null) {
    if (element?.isConnected) element.focus();
    else if (headingRef.current) headingRef.current.focus();
    else focusFallback();
  }

  function confirm(action: EvidenceAction, item: TaskEvidenceItem, trigger: HTMLElement) {
    lastTrigger.current = trigger;
    setConfirming({ action, item });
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
          {evidenceEntries(task.evidence).map((entry) =>
            entry.kind === "manual" ? (
              <li key={entry.item.id} className="p-3" {...evidenceRowData(entry.item)}>
                <EvidenceRow item={entry.item} rights={rights} onAction={confirm} />
              </li>
            ) : (
              <li key={entry.key} data-evidence-source={entry.key} className="flex flex-col gap-3 p-3">
                <div {...evidenceRowData(entry.latest)}>
                  <EvidenceRow item={entry.latest} rights={rights} onAction={confirm} />
                </div>
                {entry.earlier.length > 0 ? (
                  <details data-evidence-earlier="" className="group">
                    <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-md text-sm text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:min-h-8 [&::-webkit-details-marker]:hidden">
                      <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open:rotate-90" />
                      {earlierUpdatesLabel(entry.earlier)}
                    </summary>
                    <ul className="mt-2 flex flex-col divide-y divide-border border-t border-border">
                      {entry.earlier.map((item) => (
                        <li key={item.id} className="py-3 last:pb-0" {...evidenceRowData(item)}>
                          <EvidenceRow item={item} rights={rights} onAction={confirm} />
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </li>
            ),
          )}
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
      <EvidenceActionDialog
        task={task}
        confirming={confirming}
        onClose={() => setConfirming(null)}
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
              />
            </div>
          </>
        );
      }}
    </TaskCommandDialog>
  );
}

/** Words of each confirmation. */
const EVIDENCE_ACTIONS = {
  withdraw: {
    title: "Withdraw this evidence?",
    describe: (name: string) => `“${name}” stays in the history marked Withdrawn and no longer counts for review.`,
    cancel: "Keep evidence",
    submit: "Withdraw",
    pending: "Withdrawing…",
    done: "Evidence withdrawn.",
    variant: "destructive",
  },
  accept: {
    title: "Accept this as evidence?",
    describe: (name: string) =>
      `“${name}” then counts as evidence for review, under your name. It does not move the task or mark it Done.`,
    cancel: "Cancel",
    submit: "Accept as evidence",
    pending: "Accepting…",
    done: "Evidence accepted.",
    variant: "default",
  },
} as const;

function EvidenceActionDialog({
  task,
  confirming,
  onClose,
  returnFocus,
}: {
  task: TaskDetail;
  confirming: { action: EvidenceAction; item: TaskEvidenceItem } | null;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const words = EVIDENCE_ACTIONS[confirming?.action ?? "withdraw"];
  return (
    <AlertDialog open={confirming !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogContent
        data-task-dialog={`${confirming?.action ?? "withdraw"}-evidence`}
        // Border and scrim set it apart; the geometry contract allows no soft shadow on an alert dialog.
        className="shadow-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <AlertDialogHeader className="text-start">
          <AlertDialogTitle>{words.title}</AlertDialogTitle>
          <AlertDialogDescription>
            {confirming === null ? "" : words.describe(evidenceName(confirming.item))}
          </AlertDialogDescription>
          {confirming?.action === "accept" && confirming.item.provenance !== undefined ? (
            <p className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
              GitHub reports <GithubStateBadge state={confirming.item.provenance.sourceState} />
            </p>
          ) : null}
        </AlertDialogHeader>
        {confirming !== null ? (
          <EvidenceActionForm task={task} action={confirming.action} item={confirming.item} onDone={onClose} />
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}

function EvidenceActionForm({
  task,
  action,
  item,
  onDone,
}: {
  task: TaskDetail;
  action: EvidenceAction;
  item: TaskEvidenceItem;
  onDone: () => void;
}) {
  const withdraw = useWithdrawTaskEvidence();
  const accept = useAcceptTaskEvidence();
  const command = action === "accept" ? accept : withdraw;
  const words = EVIDENCE_ACTIONS[action];
  const taskQuery = useTask(task.id);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState<string | null>(null);

  async function confirm() {
    setMessage(null);
    try {
      await command.mutateAsync({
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
    toast.success(words.done);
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
        <AlertDialogCancel className={TOUCH_BUTTON}>{words.cancel}</AlertDialogCancel>
        <Button
          type="button"
          variant={words.variant}
          className={TOUCH_BUTTON}
          disabled={command.isPending}
          onClick={() => void confirm()}
        >
          {command.isPending ? words.pending : words.submit}
        </Button>
      </AlertDialogFooter>
    </>
  );
}
