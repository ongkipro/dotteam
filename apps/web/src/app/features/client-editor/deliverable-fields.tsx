import {
  CLIENT_ALT_TEXT_MAX_LENGTH,
  CLIENT_DELIVERABLES_MAX,
  CLIENT_DELIVERABLE_TITLE_MAX_LENGTH,
  CLIENT_LINK_URL_MAX_LENGTH,
  type ClientDraftDeliverable,
  type DeliverableCandidatesResponse,
} from "@dotteam/shared/contracts/client-journey";
import { Link2, Trash2 } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDeliverableCandidates } from "../../api/client-publications";
import { DIALOG_FIELD, FieldError } from "../project-timeline/timeline-dialog";
import { EditorField, EditorSection } from "./editor-field";
import { newRowKey, type DeliverableRow } from "./editor-form";
import { DELIVERABLE_KIND_LABELS } from "./publication-rules";

type Candidate = DeliverableCandidatesResponse["items"][number];

/**
 * Deliverables of the draft (`B04-L2-07`): files come only from the project's
 * task evidence (`deliverable-candidates`), links are typed. A new row has no
 * title: a file name is internal and never becomes public text by itself.
 */
export function DeliverableFields({
  projectId,
  idPrefix,
  rows,
  onChange,
  errors,
  disabled,
}: {
  projectId: string;
  idPrefix: string;
  rows: readonly DeliverableRow[];
  onChange: (rows: DeliverableRow[]) => void;
  errors: Readonly<Record<string, string>>;
  disabled: boolean;
}) {
  const candidates = useDeliverableCandidates(projectId);
  const pickerRef = useRef<HTMLButtonElement>(null);
  const addLinkRef = useRef<HTMLButtonElement>(null);
  const chosen = new Set(rows.flatMap((row) => (row.item.kind === "file" ? [row.item.fileRevisionId] : [])));
  const available = (candidates.data ?? []).filter((candidate) => !chosen.has(candidate.fileRevisionId));
  const full = rows.length >= CLIENT_DELIVERABLES_MAX;

  function change(key: string, item: ClientDraftDeliverable) {
    onChange(rows.map((row) => (row.key === key ? { ...row, item } : row)));
  }

  function remove(key: string) {
    onChange(rows.filter((row) => row.key !== key));
    (pickerRef.current?.disabled === false ? pickerRef.current : addLinkRef.current)?.focus();
  }

  let pickerHint = "Files come from this project's task evidence.";
  if (full) pickerHint = `A publication holds at most ${CLIENT_DELIVERABLES_MAX} deliverables.`;
  else if (candidates.isPending) pickerHint = "Loading files…";
  else if (candidates.data === undefined) pickerHint = "The files could not be loaded.";
  else if (candidates.data.length === 0) pickerHint = "No image or PDF is attached as task evidence yet.";
  else if (available.length === 0) pickerHint = "Every available file is already listed.";

  return (
    <EditorSection id={`${idPrefix}-deliverables`} title="Deliverables">
      {rows.length === 0 ? <p className="text-sm text-text-secondary">No deliverables in this draft.</p> : null}
      {rows.length > 0 ? (
        <ol className="flex flex-col divide-y divide-border">
          {rows.map((row, index) => (
            <DeliverableItem
              key={row.key}
              id={`${idPrefix}-deliverable-${row.key}`}
              position={index + 1}
              row={row}
              candidate={
                row.item.kind === "file"
                  ? candidates.data?.find((entry) => row.item.kind === "file" && entry.fileRevisionId === row.item.fileRevisionId)
                  : undefined
              }
              errors={errors}
              disabled={disabled}
              onChange={(item) => change(row.key, item)}
              onRemove={() => remove(row.key)}
            />
          ))}
        </ol>
      ) : null}
      <FieldError id={`${idPrefix}-deliverables-error`} message={errors.deliverables} />
      {disabled ? null : (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`${idPrefix}-add-file`}>Add a file</Label>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
            <Select
              value=""
              disabled={full || available.length === 0}
              onValueChange={(fileRevisionId) =>
                onChange([...rows, { key: newRowKey(), item: { kind: "file", fileRevisionId, title: "", altText: "" } }])
              }
            >
              <SelectTrigger
                ref={pickerRef}
                id={`${idPrefix}-add-file`}
                aria-describedby={`${idPrefix}-add-file-hint`}
                className={`${DIALOG_FIELD} w-full min-w-0 data-[size=default]:h-11 md:data-[size=default]:h-9 sm:flex-1`}
              >
                <SelectValue placeholder="Choose task evidence" />
              </SelectTrigger>
              <SelectContent className="max-w-[calc(100vw-2rem)]">
                {available.map((candidate) => (
                  <SelectItem key={candidate.fileRevisionId} value={candidate.fileRevisionId} className="min-h-11 md:min-h-8">
                    <span className="break-words [overflow-wrap:anywhere]">{candidateText(candidate)}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              ref={addLinkRef}
              type="button"
              variant="outline"
              className="h-11 md:h-9"
              disabled={full}
              onClick={() => onChange([...rows, { key: newRowKey(), item: { kind: "link", url: "", title: "" } }])}
            >
              <Link2 aria-hidden="true" />
              Add link
            </Button>
          </div>
          <p id={`${idPrefix}-add-file-hint`} className="text-sm text-text-secondary">
            {pickerHint}
          </p>
          {candidates.isError ? (
            <Button
              type="button"
              variant="outline"
              className="h-11 self-start md:h-9"
              disabled={candidates.isFetching}
              onClick={() => void candidates.refetch()}
            >
              {candidates.isFetching ? "Retrying…" : "Retry loading files"}
            </Button>
          ) : null}
        </div>
      )}
    </EditorSection>
  );
}

function candidateText(candidate: Candidate): string {
  return `${candidate.fileName} · ${DELIVERABLE_KIND_LABELS[candidate.kind]} · revision ${candidate.revisionNumber} · ${candidate.task.name}`;
}

function DeliverableItem({
  id,
  position,
  row,
  candidate,
  errors,
  disabled,
  onChange,
  onRemove,
}: {
  id: string;
  position: number;
  row: DeliverableRow;
  candidate: Candidate | undefined;
  errors: Readonly<Record<string, string>>;
  disabled: boolean;
  onChange: (item: ClientDraftDeliverable) => void;
  onRemove: () => void;
}) {
  const { item } = row;
  const error = (field: string) => errors[`deliverables.${row.key}.${field}`];
  let source = "Link";
  if (item.kind === "file") source = candidate === undefined ? "Task evidence file" : candidateText(candidate);
  return (
    <li
      data-editor-deliverable={item.kind}
      data-file-unavailable={error("fileRevisionId") === undefined ? undefined : ""}
      tabIndex={error("fileRevisionId") === undefined ? undefined : -1}
      className="flex min-w-0 flex-col gap-3 py-4 outline-none first:pt-0 last:pb-0"
    >
      <div className="flex min-w-0 items-start justify-between gap-3">
        <p className="min-w-0 pt-2 text-sm break-words text-text-secondary [overflow-wrap:anywhere]">
          <span className="font-medium text-foreground">{position}.</span> {source}
        </p>
        {disabled ? null : (
          <Button
            type="button"
            variant="ghost"
            className="size-11 shrink-0 md:size-9"
            aria-label={`Remove deliverable ${position}`}
            onClick={onRemove}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        )}
      </div>
      <FieldError id={`${id}-file-error`} message={error("fileRevisionId")} />
      <EditorField
        id={`${id}-title`}
        label="Deliverable title"
        value={item.title}
        maxLength={CLIENT_DELIVERABLE_TITLE_MAX_LENGTH}
        disabled={disabled}
        error={error("title")}
        onChange={(title) => onChange({ ...item, title })}
      />
      {item.kind === "link" ? (
        <EditorField
          id={`${id}-url`}
          label="Link address"
          type="url"
          value={item.url}
          maxLength={CLIENT_LINK_URL_MAX_LENGTH}
          disabled={disabled}
          error={error("url")}
          hint="Starts with https://"
          onChange={(url) => onChange({ ...item, url })}
        />
      ) : candidate?.kind === "pdf" ? null : (
        <EditorField
          id={`${id}-alt`}
          label="Image description"
          value={item.altText}
          maxLength={CLIENT_ALT_TEXT_MAX_LENGTH}
          disabled={disabled}
          error={error("altText")}
          hint="Required for images. Describes the image to people who cannot see it."
          onChange={(altText) => onChange({ ...item, altText })}
        />
      )}
    </li>
  );
}
