import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { toWibCalendarDate } from "@dotteam/shared";
import { useBlocker, useMatches } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { StatusDot } from "@/components/coordination/status-dot";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ApiError } from "../../api/client";
import { useClientJourney, useClientPreview } from "../../api/client-publications";
import { useProject } from "../../api/projects";
import { formatCalendarDate } from "../../lib/format";
import { DIALOG_BUTTON } from "../project-timeline/timeline-dialog";
import { DraftForm } from "./draft-form";
import { fieldProblems, openFieldErrors } from "./editor-form";
import { PreviewPanel, type PreviewView } from "./preview-panel";
import { PublicationHistory } from "./publication-history";
import { IntentKeys, publishBlockedReason, publishRefusal } from "./publication-rules";
import { PublishDialog, type PublishIntent } from "./publish-dialog";
import { useDraftEditor, type Journey } from "./use-draft-editor";

// UI-10 publication page (`ui.client-editor`, TASK-103, AC-07, AC-CJ-03,
// AC-CJ-04, AC-CJ-06, `B04-L1-05`, `B04-L2-12`): the status strip, the shared
// client draft beside its exact preview, publishing through the confirmation
// dialog, and the immutable history. Below 1024 px the preview is a toggled
// panel. Publish sits with the preview, so it is only ever reached with the
// preview on screen. The client layout already keeps Staff out.

type Panel = "edit" | "preview";

/** An invalid field, or a deliverable whose file is no longer available. */
const INVALID_FIELD = '[aria-invalid="true"], [data-file-unavailable]';

export function ClientPublicationPage({ projectId }: { projectId: string }) {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const project = useProject(projectId);
  const journey = useClientJourney(projectId);

  let state: "loading" | "error" | "ready" = "ready";
  let body: ReactNode;
  if (project.data !== undefined && journey.data !== undefined) {
    body = <PublicationEditor key={projectId} project={project.data} journey={journey.data} />;
  } else if (project.isError || journey.isError) {
    state = "error";
    body = (
      <DataState
        state="error"
        title="The publication could not be loaded."
        onRetry={() => {
          if (project.isError) void project.refetch();
          if (journey.isError) void journey.refetch();
        }}
        retrying={project.isFetching || journey.isFetching}
        className="py-0"
      />
    );
  } else {
    state = "loading";
    body = (
      <DataState state="loading" label="Loading the publication…" rows={6} className="py-0 [&_[data-slot=skeleton]]:animate-none" />
    );
  }
  return (
    <main
      data-route-id={routeId}
      data-client-page="publication"
      data-client-editor-state={state}
      className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6"
    >
      <div className="flex w-full max-w-7xl min-w-0 flex-col gap-6">
        <div className="flex min-w-0 flex-col gap-1">
          <p data-slot="client-project-name" className="text-sm break-words text-text-secondary [overflow-wrap:anywhere]">
            {project.data?.name ?? "\u00a0"}
          </p>
          <h1 className="text-2xl leading-8 font-semibold text-foreground">Publication</h1>
        </div>
        {body}
      </div>
    </main>
  );
}

function StatusStrip({ journey }: { journey: Journey }) {
  const current = journey.history.find((publication) => publication.id === journey.currentPublicationId);
  const awaiting = journey.freshness?.state === "awaiting_update";
  return (
    <div data-slot="publication-status-strip" className="flex flex-wrap items-center gap-x-6 gap-y-2 border-y border-border py-3 text-sm font-medium text-foreground">
      {journey.archivedAt === null ? null : (
        <span className="inline-flex items-center gap-1.5">
          <StatusDot tone="neutral" />
          Archived
        </span>
      )}
      <span className="inline-flex items-center gap-1.5 tabular-nums">
        <StatusDot tone={current === undefined ? "unknown" : "success"} />
        {current === undefined
          ? "Not published"
          : `Published v${current.pubVersion} · ${formatCalendarDate(toWibCalendarDate(current.publishedAt))}`}
      </span>
      {awaiting ? (
        <span className="inline-flex items-center gap-1.5">
          <StatusDot tone="warning" />
          Awaiting update
        </span>
      ) : null}
      {journey.archivedAt === null ? null : (
        <span className="font-normal text-text-secondary">The draft can no longer be changed or published.</span>
      )}
    </div>
  );
}

function PublicationEditor({ project, journey }: { project: ProjectDetail; journey: Journey }) {
  const projectId = project.id;
  const readOnly = !journey.allowedActions.editDraft;
  const editor = useDraftEditor(projectId, journey);
  const { refetch: refetchJourney } = useClientJourney(projectId);
  const preview = useClientPreview(projectId, editor.base.version);
  const [panel, setPanel] = useState<Panel>("edit");
  const [publishIntent, setPublishIntent] = useState<PublishIntent | null>(null);
  const [changeNote, setChangeNote] = useState("");
  const [staleSignature, setStaleSignature] = useState<string | null>(null);
  const [publishKeys] = useState(() => new IntentKeys());
  const [focusInvalidSeq, setFocusInvalidSeq] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const publishRef = useRef<HTMLButtonElement>(null);
  const focusRefusal = useRef(false);

  const previewError = preview.error instanceof ApiError ? preview.error : null;
  const previewFieldErrors = previewError?.fieldErrors;
  const refusedDraft = previewFieldErrors !== undefined && Object.keys(previewFieldErrors).length > 0;
  const view: PreviewView = previewView();
  const sourcesChanged = preview.data !== undefined && preview.data.sourceSignature === staleSignature;

  function previewView(): PreviewView {
    if (editor.base.version === null) return { status: "unsaved" };
    if (preview.isFetching && preview.data === undefined) return { status: "loading" };
    if (preview.isError && refusedDraft) {
      return { status: "refused", message: "Complete the marked fields, then save the draft again." };
    }
    if (preview.data === undefined || preview.isError) return { status: "failed" };
    return { status: "shown", preview: preview.data };
  }

  const { draft: baseDraft, rowKeys } = editor.base;
  const previewProblems = useMemo(
    () => (previewFieldErrors === undefined ? null : fieldProblems(previewFieldErrors, { draft: baseDraft, rowKeys })),
    [previewFieldErrors, baseDraft, rowKeys],
  );
  const errors = readOnly
    ? {}
    : { ...openFieldErrors(previewProblems, editor.form), ...openFieldErrors(editor.refused, editor.form) };

  // The preview of a draft just saved was refused: go to the first field it names.
  useEffect(() => {
    if (!focusRefusal.current || preview.isFetching) return;
    focusRefusal.current = false;
    if (refusedDraft) showFirstInvalid();
  }, [preview.isFetching, refusedDraft]);

  // Focus moves after the render that marks the fields: a fixed frame can come before it on a slow device.
  useEffect(() => {
    if (focusInvalidSeq === 0) return;
    formRef.current?.querySelector<HTMLElement>(INVALID_FIELD)?.focus();
  }, [focusInvalidSeq]);

  function showFirstInvalid() {
    setPanel("edit");
    setFocusInvalidSeq((n) => n + 1);
  }

  async function save() {
    const outcome = await editor.submit();
    if (outcome === "saved") focusRefusal.current = true;
    if (outcome === "refused") showFirstInvalid();
    if (outcome === "conflict") void refetchJourney();
  }

  const refusal = publishRefusal(journey.allowedActions, project.requiresOwnerApproval);
  const blocked = publishBlockedReason({
    draftVersion: editor.base.version,
    unsavedChanges: editor.unsavedChanges,
    draftChangedElsewhere: editor.changedElsewhere,
    preview:
      view.status === "shown"
        ? preview.isFetching
          ? { status: "loading" }
          : { status: "shown", draftVersion: view.preview.draftVersion }
        : { status: view.status === "unsaved" ? "loading" : view.status },
    sourcesChanged,
  });

  return (
    <>
      <StatusStrip journey={journey} />
      <div role="group" aria-label="Show" className="flex gap-2 lg:hidden">
        {(["edit", "preview"] as const).map((value) => (
          <Button
            key={value}
            type="button"
            variant={panel === value ? "secondary" : "outline"}
            aria-pressed={panel === value}
            className="h-11 flex-1 md:h-9 md:flex-none"
            onClick={() => setPanel(value)}
          >
            {value === "edit" ? "Draft" : "Preview"}
          </Button>
        ))}
      </div>
      <div className="grid min-w-0 gap-8 lg:grid-cols-2">
        <div className={cn("flex min-w-0 flex-col gap-3", panel === "preview" && "max-lg:hidden")}>
          <h2 className="text-lg font-semibold text-foreground">Draft</h2>
          <DraftForm
            projectId={projectId}
            editor={editor}
            errors={errors}
            readOnly={readOnly}
            onSave={() => void save()}
            formRef={formRef}
          />
        </div>
        <div className={cn("min-w-0", panel === "edit" && "max-lg:hidden")}>
          <PreviewPanel
            view={view}
            outdatedDraft={editor.unsavedChanges}
            sourcesChanged={sourcesChanged}
            refreshing={preview.isFetching}
            onRefresh={() => void preview.refetch()}
            onShowFields={showFirstInvalid}
            actions={
              readOnly ? null : (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <Button
                    ref={publishRef}
                    type="button"
                    className={DIALOG_BUTTON}
                    variant={refusal === null ? "default" : "outline"}
                    disabled={blocked !== null}
                    aria-describedby="client-publish-note"
                    onClick={() => {
                      if (view.status !== "shown") return;
                      setPublishIntent({
                        preview: view.preview,
                        nextVersion: (journey.history[0]?.pubVersion ?? 0) + 1,
                        deliverableCount: baseDraft.deliverables.length,
                      });
                    }}
                  >
                    {refusal === null ? "Publish…" : "Review publication"}
                  </Button>
                  <p id="client-publish-note" data-slot="publish-note" className="min-w-0 text-sm text-text-secondary">
                    {[refusal, blocked].filter((text) => text !== null).join(". ")}
                  </p>
                </div>
              )
            }
          />
        </div>
      </div>
      <PublicationHistory
        projectId={projectId}
        journeyVersion={journey.draftVersion}
        history={journey.history}
        reloadVersion={async () => (await refetchJourney()).data?.draftVersion ?? null}
      />
      <PublishDialog
        intent={publishIntent}
        onClose={() => setPublishIntent(null)}
        returnFocus={() => publishRef.current?.focus()}
        projectId={projectId}
        refusal={refusal}
        changeNote={changeNote}
        onChangeNote={setChangeNote}
        keys={publishKeys}
        onPublished={() => {
          setPublishIntent(null);
          setChangeNote("");
        }}
        onSourcesChanged={setStaleSignature}
        onDraftChanged={() => void refetchJourney()}
        onRefreshPreview={() => {
          setPublishIntent(null);
          void preview.refetch();
        }}
      />
      <LeaveGuard active={editor.unsavedChanges && !readOnly} />
    </>
  );
}

/** Asks before unsaved draft text is lost to another page (docs/spec/03: unsaved edits have explicit recovery). */
function LeaveGuard({ active }: { active: boolean }) {
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => active && current.pathname !== next.pathname,
    enableBeforeUnload: () => active,
    withResolver: true,
  });
  return (
    <AlertDialog open={blocker.status === "blocked"} onOpenChange={(open) => (open ? undefined : blocker.reset?.())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
          <AlertDialogDescription>Your unsaved changes to the client draft will be lost.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className={DIALOG_BUTTON}>Keep editing</AlertDialogCancel>
          <AlertDialogAction className={DIALOG_BUTTON} onClick={() => blocker.proceed?.()}>
            Leave page
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
