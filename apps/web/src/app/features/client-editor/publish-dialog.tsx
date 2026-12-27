import { CLIENT_CHANGE_NOTE_MAX_LENGTH, type ClientPreviewResponse } from "@dotteam/shared/contracts/client-journey";
import { UNKNOWN_VALUE } from "@/components/coordination/logic/progress";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ProjectHealthBadge } from "@/components/coordination/project-health-badge";
import { ProjectProgressDisplay } from "@/components/coordination/project-progress-display";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "../../api/client";
import { usePublishClientJourney } from "../../api/client-publications";
import { useProjectMilestones } from "../../api/milestones";
import { useProjectHealth } from "../../api/projects";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  TimelineDialog,
} from "../project-timeline/timeline-dialog";
import {
  DRAFT_CHANGED_TITLE,
  isSourcesChanged,
  isVersionConflict,
  refusalMessage,
  SOURCES_CHANGED_DETAIL,
  SOURCES_CHANGED_TITLE,
  type IntentKeys,
} from "./publication-rules";

type Stop = { kind: "sources" } | { kind: "draft" } | { kind: "refused"; message: string };

/** What the reader reviews, taken when the dialog opens: a later refetch never changes what is confirmed. */
export interface PublishIntent {
  /** The preview on screen; exactly its draft version and signature are sent. */
  preview: ClientPreviewResponse;
  nextVersion: number;
  deliverableCount: number;
}

interface PublishDialogProps {
  projectId: string;
  /** Why this reader may not publish, or `null`. */
  refusal: string | null;
  /** Kept by the page, so a conflict never loses it. */
  changeNote: string;
  onChangeNote: (value: string) => void;
  keys: IntentKeys;
  onPublished: () => void;
  onSourcesChanged: (sourceSignature: string) => void;
  onDraftChanged: () => void;
  onRefreshPreview: () => void;
}

/** The only way to publish (`UI-10`): what the next version carries, then an explicit submit. */
export function PublishDialog({
  intent,
  onClose,
  returnFocus,
  ...props
}: PublishDialogProps & { intent: PublishIntent | null; onClose: () => void; returnFocus: () => void }) {
  return (
    <TimelineDialog
      open={intent !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      returnFocus={returnFocus}
      slot="publish-client"
      title={intent === null ? "Publish" : `Publish version ${intent.nextVersion}`}
      description="Everyone with an active link to this project will see this version."
    >
      {intent === null ? null : <PublishForm intent={intent} {...props} />}
    </TimelineDialog>
  );
}

function PublishForm({
  projectId,
  intent: { preview, nextVersion, deliverableCount },
  refusal,
  changeNote,
  onChangeNote,
  keys,
  onPublished,
  onSourcesChanged,
  onDraftChanged,
  onRefreshPreview,
}: PublishDialogProps & { intent: PublishIntent }) {
  const id = useId();
  const publish = usePublishClientJourney();
  const [stop, setStop] = useState<Stop | null>(null);
  const conflict = stop !== null && stop.kind !== "refused";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (publish.isPending || conflict || refusal !== null) return;
    setStop(null);
    const note = changeNote.trim();
    const input = {
      expectedVersion: preview.draftVersion,
      expectedSourceSignature: preview.sourceSignature,
      ...(note === "" ? {} : { changeNote: note }),
    };
    try {
      const response = await publish.mutateAsync({ projectId, input, idempotencyKey: keys.keyFor("publish", input) });
      keys.settled("publish");
      toast.success(`Version ${response.publication.pubVersion} published.`);
      onPublished();
    } catch (error) {
      if (error instanceof ApiError && isSourcesChanged(error)) {
        keys.settled("publish");
        setStop({ kind: "sources" });
        onSourcesChanged(preview.sourceSignature);
      } else if (error instanceof ApiError && isVersionConflict(error)) {
        keys.settled("publish");
        setStop({ kind: "draft" });
        onDraftChanged();
      } else {
        setStop({ kind: "refused", message: refusalMessage(error) });
      }
    }
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <ResponsiveDialogBody data-slot="timeline-dialog-body" className="gap-4">
        <PublishFacts projectId={projectId} nextVersion={nextVersion} deliverableCount={deliverableCount} />
        {refusal === null ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-note`}>Change note (optional)</Label>
            <Textarea
              id={`${id}-note`}
              value={changeNote}
              maxLength={CLIENT_CHANGE_NOTE_MAX_LENGTH}
              disabled={publish.isPending}
              aria-describedby={`${id}-note-hint`}
              onChange={(event) => onChangeNote(event.target.value)}
            />
            <p id={`${id}-note-hint`} className="text-text-secondary">
              For your team&apos;s history only. Clients do not see it.
            </p>
          </div>
        ) : null}
      </ResponsiveDialogBody>
      <ResponsiveDialogPinned data-slot="timeline-dialog-pinned">
        <StopAlert stop={stop} />
        {refusal === null ? null : (
          <p id={`${id}-refusal`} data-slot="publish-refusal" className="font-medium text-foreground">
            {refusal}
          </p>
        )}
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          {conflict ? (
            <Button type="button" className={DIALOG_BUTTON} onClick={onRefreshPreview}>
              Refresh preview
            </Button>
          ) : (
            <Button
              type="submit"
              className={DIALOG_BUTTON}
              disabled={publish.isPending || refusal !== null}
              aria-describedby={refusal === null ? undefined : `${id}-refusal`}
            >
              {publish.isPending ? "Publishing…" : `Publish version ${nextVersion}`}
            </Button>
          )}
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}

function StopAlert({ stop }: { stop: Stop | null }) {
  if (stop === null) return null;
  const [title, detail] = {
    sources: [SOURCES_CHANGED_TITLE, SOURCES_CHANGED_DETAIL],
    draft: [DRAFT_CHANGED_TITLE, "Nothing was published. Check the preview of the latest draft before you publish it."],
    refused: ["Not published", stop.kind === "refused" ? stop.message : ""],
  }[stop.kind] as [string, string];
  return (
    <Alert variant={stop.kind === "refused" ? "destructive" : "default"} data-publish-alert={stop.kind}>
      <AlertTitle className="line-clamp-none">{title}</AlertTitle>
      <AlertDescription>
        <p>{detail}</p>
      </AlertDescription>
    </Alert>
  );
}

/** One label with its value: stacked on a phone, two columns of the list from `sm`. */
const FACT = "flex min-w-0 flex-col gap-1 sm:contents";

/** Health and progress as the project has them now (`B04-L2-03`): a missing value reads `Unknown`, never `0`. */
function PublishFacts({
  projectId,
  nextVersion,
  deliverableCount,
}: {
  projectId: string;
  nextVersion: number;
  deliverableCount: number;
}) {
  const health = useProjectHealth(projectId);
  const plan = useProjectMilestones(projectId);
  const progress = plan.data?.progress;
  return (
    <dl data-slot="publish-facts" className="grid gap-x-6 gap-y-3 sm:grid-cols-[auto_minmax(0,1fr)]">
      <div className={FACT}>
        <dt className="text-text-secondary">Next version</dt>
        <dd className="font-medium text-foreground tabular-nums">v{nextVersion}</dd>
      </div>
      <div className={FACT}>
        <dt className="text-text-secondary">Health</dt>
        <dd>
          {health.data === undefined ? (
            <PendingFact failed={health.isError} />
          ) : (
            <ProjectHealthBadge health={health.data.health} />
          )}
        </dd>
      </div>
      <div className={FACT}>
        <dt className="text-text-secondary">Progress basis</dt>
        <dd>
          {progress === undefined ? (
            <PendingFact failed={plan.isError} />
          ) : (
            <ProjectProgressDisplay
              progress={
                progress.reportingMode === "finite"
                  ? progress
                  : {
                      reportingMode: "retainer",
                      periodKpiCount: progress.periodKpis.length,
                      unknownActualCount: progress.periodKpis.filter((kpi) => kpi.actual === UNKNOWN_VALUE).length,
                    }
              }
            />
          )}
        </dd>
      </div>
      <div className={FACT}>
        <dt className="text-text-secondary">Deliverables</dt>
        <dd data-slot="publish-deliverable-count" className="text-foreground tabular-nums">
          {deliverableCount}
        </dd>
      </div>
    </dl>
  );
}

function PendingFact({ failed }: { failed: boolean }) {
  return failed ? (
    <span className="text-text-secondary">Could not be loaded here. The preview shows it.</span>
  ) : (
    <Skeleton aria-label="Loading" className="h-5 w-32 animate-none" />
  );
}
