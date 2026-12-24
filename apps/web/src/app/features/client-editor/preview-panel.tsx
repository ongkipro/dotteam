import type { ClientPreviewResponse } from "@dotteam/shared/contracts/client-journey";
import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DIALOG_BUTTON } from "../project-timeline/timeline-dialog";
import { SOURCES_CHANGED_DETAIL, SOURCES_CHANGED_TITLE } from "./publication-rules";

/** The preview of the saved draft, or why there is none. */
export type PreviewView =
  | { status: "unsaved" }
  | { status: "loading" }
  | { status: "refused"; message: string }
  | { status: "failed" }
  | { status: "shown"; preview: ClientPreviewResponse };

/**
 * The exact preview (`B04-L1-05`): the document the server would publish now
 * in a frame that runs no script and opens or downloads nothing.
 * `allow-same-origin` only lets the session-gated images load.
 */
export function PreviewPanel({
  view,
  outdatedDraft,
  sourcesChanged,
  refreshing,
  onRefresh,
  onShowFields,
  actions,
}: {
  view: PreviewView;
  /** Typed text is not in the preview yet. */
  outdatedDraft: boolean;
  sourcesChanged: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onShowFields: () => void;
  actions: ReactNode;
}) {
  return (
    <section aria-label="Preview" data-preview-state={view.status} className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-20">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-foreground">Preview</h2>
        <div className="flex flex-wrap items-center gap-2">
          {view.status === "shown" ? (
            <Button type="button" variant="outline" className={DIALOG_BUTTON} disabled={refreshing} onClick={onRefresh}>
              <RefreshCw aria-hidden="true" />
              {refreshing ? "Refreshing…" : "Refresh preview"}
            </Button>
          ) : null}
        </div>
      </div>
      {actions}
      {sourcesChanged ? (
        <Alert data-editor-alert="sources-changed">
          <AlertTitle className="line-clamp-none">{SOURCES_CHANGED_TITLE}</AlertTitle>
          <AlertDescription>
            <p>{SOURCES_CHANGED_DETAIL}</p>
          </AlertDescription>
        </Alert>
      ) : null}
      {outdatedDraft && view.status === "shown" ? (
        <p className="text-sm text-text-secondary">This preview shows the last saved draft, without your unsaved changes.</p>
      ) : null}
      <PreviewBody view={view} refreshing={refreshing} onRefresh={onRefresh} onShowFields={onShowFields} />
    </section>
  );
}

function PreviewBody({
  view,
  refreshing,
  onRefresh,
  onShowFields,
}: {
  view: PreviewView;
  refreshing: boolean;
  onRefresh: () => void;
  onShowFields: () => void;
}) {
  switch (view.status) {
    case "unsaved":
      return <DataState state="empty" title="No preview yet" description="Save the draft to see the page clients would get." />;
    case "loading":
      return <DataState state="loading" label="Preparing the preview…" rows={6} className="[&_[data-slot=skeleton]]:animate-none" />;
    case "failed":
      return <DataState state="error" title="The preview could not be loaded." onRetry={onRefresh} retrying={refreshing} />;
    case "refused":
      return (
        <DataState
          state="empty"
          title="This draft is not ready to preview"
          description={view.message}
          action={
            <Button type="button" variant="outline" className={DIALOG_BUTTON} onClick={onShowFields}>
              Go to the first field
            </Button>
          }
        />
      );
    case "shown":
      return (
        <iframe
          title="Draft preview — not published"
          sandbox="allow-same-origin"
          srcDoc={view.preview.html}
          data-draft-version={view.preview.draftVersion}
          className="h-[75dvh] w-full rounded-lg border border-border bg-background lg:h-[calc(100dvh-15rem)] lg:min-h-96"
        />
      );
  }
}
