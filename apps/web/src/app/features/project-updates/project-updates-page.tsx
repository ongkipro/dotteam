import type { ProjectUpdate, UpdateSuggestedBlocker } from "@dotteam/shared/contracts/updates";
import { Link, useMatches, useNavigate } from "@tanstack/react-router";
import { ArrowLeftRight, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { DataState } from "@/components/data-state/data-state";
import { wibToday } from "@/components/execution/logic/due-date";
import { personName } from "@/components/execution/logic/task-labels";
import { BlockedLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { useProject } from "../../api/projects";
import { useProjectUpdates, useUpdateSuggestions } from "../../api/updates";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";
import type { DecisionSearch } from "../messages/messages-search";
import { useShellMe } from "../shell/use-shell-me";
import { useMessagesFeature } from "../workspace-overview/attention-state";
import { UpdateComposer, type UpdateComposerMode, type UpdateComposerOutcome } from "./update-composer";
import { defaultUpdatePeriod } from "./update-composer-logic";
import { updatePeriodText } from "./update-display";
import { UpdateEntry } from "./update-entry";

// UI-04 project Updates tab (`ui.project-updates`, TASK-069, AC-04,
// `docs/spec/04` UI-04): project context → open blockers (live references
// from the suggestion read) → the composer and the member's own drafts →
// the chronological feed of posted updates, newest first. Updates are
// Basecamp-style entries on white, divided by hairlines: no chat bubbles, no
// KPI tiles and no client-publish label. The project layout (TASK-055)
// renders the neutral not-found for a hidden project, so this page never
// shows a hidden project's data. TASK-093: comments on posted updates carry
// their assignment bar, and a link leads to the project's Handovers tab.
// TASK-190: Record decision in the project discussion opens a blank composer
// here. No message text comes along, and closing it returns to the message.

/** `data-updates-state` of the page `main`. */
export type ProjectUpdatesState = "loading" | "error" | "empty" | "ready";

const BLOCKERS_SHOWN = 10;

function OpenBlockerRow({ blocker }: { blocker: UpdateSuggestedBlocker }) {
  return (
    <li data-blocker-id={blocker.id} className="flex flex-col gap-1 px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link
          to="/app/tasks/$taskId"
          params={{ taskId: blocker.task.id }}
          className="inline-flex min-h-6 items-center rounded-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {blocker.task.title}
        </Link>
        {blocker.critical ? <BlockedLabel className="text-sm" /> : null}
        <span className="text-sm text-text-secondary">
          {blocker.critical ? "Critical" : blocker.required ? "Required" : "Not required"} ·{" "}
          {blocker.status === "mitigating" ? "Mitigating" : "Open"}
        </span>
      </div>
      <p className="text-sm break-words text-foreground [overflow-wrap:anywhere]">{blocker.impact}</p>
      <p className="text-sm text-text-secondary [overflow-wrap:anywhere]">
        Next: {blocker.nextAction} · {personName(blocker.owner.name)} · Follow up{" "}
        <time dateTime={blocker.followUpDate} className="tabular-nums">
          {formatCalendarDate(blocker.followUpDate)}
        </time>
      </p>
    </li>
  );
}

function OpenBlockersSection({ projectId }: { projectId: string }) {
  const headingId = useId();
  const [period] = useState(() => defaultUpdatePeriod(wibToday()));
  const suggestions = useUpdateSuggestions(projectId, period);
  const blockers = suggestions.data?.openBlockers ?? [];
  let content;
  if (suggestions.isPending) {
    content = <DataState state="loading" label="Loading open blockers…" rows={2} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  } else if (suggestions.isError && suggestions.data === undefined) {
    content = (
      <DataState
        state="error"
        title="Open blockers could not be loaded."
        onRetry={() => void suggestions.refetch()}
        retrying={suggestions.isFetching}
        className="py-0"
      />
    );
  } else if (blockers.length === 0) {
    content = <p className="text-sm text-text-secondary">No open blockers.</p>;
  } else {
    const more = blockers.length - BLOCKERS_SHOWN;
    content = (
      <>
        <ul className="divide-y divide-border rounded-lg border border-border bg-background">
          {blockers.slice(0, BLOCKERS_SHOWN).map((blocker) => (
            <OpenBlockerRow key={blocker.id} blocker={blocker} />
          ))}
        </ul>
        {more > 0 || suggestions.data?.openBlockersTruncated ? (
          <p className="text-sm text-text-secondary">
            Showing the {BLOCKERS_SHOWN} with the soonest follow-up of{" "}
            {suggestions.data?.openBlockersTruncated ? "more than 100" : blockers.length} open blockers.
          </p>
        ) : null}
      </>
    );
  }
  return (
    <section aria-labelledby={headingId} data-updates-section="blockers" className="flex flex-col gap-3">
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        Open blockers
      </h2>
      {content}
    </section>
  );
}

function DraftList({
  drafts,
  onOpen,
}: {
  drafts: readonly ProjectUpdate[];
  onOpen: (draft: ProjectUpdate, trigger: HTMLButtonElement) => void;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-updates-section="drafts" className="flex flex-col gap-3">
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        Your drafts
      </h2>
      <ul className="divide-y divide-border rounded-lg border border-border bg-background">
        {drafts.map((draft) => (
          <li key={draft.id} data-draft-id={draft.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="line-clamp-2 font-medium break-words text-foreground [overflow-wrap:anywhere]">
                {draft.summary}
              </span>
              <span className="text-sm text-text-secondary">
                Draft · {updatePeriodText(draft)} · Saved{" "}
                <time dateTime={draft.updatedAt} className="tabular-nums">
                  {formatWibInstant(draft.updatedAt)}
                </time>
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              className="h-11 md:h-9"
              onClick={(event) => onOpen(draft, event.currentTarget)}
            >
              Continue editing
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ProjectUpdatesPage({ projectId, decision }: { projectId: string; decision: DecisionSearch }) {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const me = useShellMe();
  const project = useProject(projectId);
  // The feeds wait for the project: an unknown project shows the layout's
  // not-found, which would unmount (and abort) reads started alongside it.
  const projectKnown = project.data !== undefined;
  const posted = useProjectUpdates(projectId, "posted", { enabled: projectKnown });
  const drafts = useProjectUpdates(projectId, "draft", { enabled: projectKnown });
  const [composer, setComposer] = useState<{ mode: UpdateComposerMode; key: number; recordId: string | null } | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const writeButton = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const composerTrigger = useRef<HTMLElement | null>(null);
  const feedHeadingId = useId();
  const navigate = useNavigate();
  const roomsOn = useMessagesFeature("rooms");
  const { discussion, message } = decision;
  /** The message a decision is recorded from; nothing while Messages is off. */
  const source = roomsOn && discussion !== undefined && message !== undefined ? { ...decision, discussion, message } : null;
  const opensDecision = source !== null && projectKnown;
  const decisionKey = opensDecision ? source.message : null;
  useEffect(() => {
    // A composer that is open already keeps its text.
    if (decisionKey !== null) setComposer((current) => current ?? { mode: { kind: "new" }, key: Date.now(), recordId: null });
  }, [decisionKey]);

  const updates = posted.data?.pages.flatMap((page) => page.items) ?? [];
  const draftItems = drafts.data?.pages.flatMap((page) => page.items) ?? [];
  // The draft open in the composer is not listed again under Your drafts.
  const otherDrafts = draftItems.filter((draft) => draft.id !== composer?.recordId);

  let state: ProjectUpdatesState;
  if (!projectKnown && project.isError) state = "error";
  else if (posted.isPending) state = "loading";
  else if (posted.isError && posted.data === undefined) state = "error";
  else state = updates.length === 0 ? "empty" : "ready";

  function openComposer(mode: UpdateComposerMode, trigger: HTMLElement | null) {
    composerTrigger.current = trigger;
    setNotice("");
    setComposer({ mode, key: Date.now(), recordId: mode.kind === "new" ? null : mode.record.id });
  }

  function closeComposer(outcome: UpdateComposerOutcome) {
    if (source !== null) {
      if (outcome === "posted") toast.success("Update posted.");
      void navigate({
        to: "/app/messages/$conversationId",
        params: { conversationId: source.discussion },
        search: { thread: source.thread, at: source.message, from: source.from },
        replace: true,
      });
      return;
    }
    const recordId = composer?.recordId ?? null;
    // Rendered at once: the buttons below exist only while no composer is open.
    flushSync(() => {
      setComposer(null);
      if (outcome === "posted") setNotice("Update posted.");
    });
    // Focus returns to what opened the composer: Write update, or the draft's own
    // Continue editing (re-rendered once its draft is listed again).
    const trigger = composerTrigger.current;
    const draftButton =
      outcome === "closed" && recordId !== null
        ? mainRef.current?.querySelector<HTMLButtonElement>(`[data-draft-id="${CSS.escape(recordId)}"] button`)
        : null;
    (trigger?.isConnected ? trigger : (draftButton ?? writeButton.current))?.focus();
  }

  let feed;
  if (state === "loading") {
    feed = <DataState state="loading" label="Loading updates…" rows={3} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  } else if (state === "error") {
    feed = (
      <DataState
        state="error"
        title="Updates could not be loaded."
        onRetry={() => void (projectKnown ? posted.refetch() : project.refetch())}
        retrying={projectKnown ? posted.isFetching : project.isFetching}
        className="py-0"
      />
    );
  } else if (state === "empty") {
    feed = (
      <DataState
        state="empty"
        title="No updates yet"
        description="Posted updates of this project appear here, newest first. Drafts stay private until you post them."
        className="py-0"
      />
    );
  } else {
    feed = (
      <>
        <div data-slot="update-feed" className="flex flex-col divide-y divide-border">
          {updates.map((update) => (
            <UpdateEntry
              key={update.id}
              update={update}
              canAmend={update.author.id === me.user.id}
              assignableComments
              onAmended={() => setNotice("Amendment saved.")}
            />
          ))}
        </div>
        {posted.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 self-start md:h-9"
            disabled={posted.isFetchingNextPage}
            onClick={() => void posted.fetchNextPage()}
          >
            {posted.isFetchingNextPage ? "Loading more…" : "Load older updates"}
          </Button>
        ) : null}
        {posted.isFetchNextPageError ? (
          <p role="alert" className="text-sm text-danger-text">
            Older updates could not be loaded. Try again.
          </p>
        ) : null}
      </>
    );
  }

  return (
    <main
      ref={mainRef}
      data-route-id={routeId}
      data-updates-state={state}
      className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6"
    >
      <div className="flex w-full max-w-5xl flex-col gap-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <p data-slot="updates-project-name" className="text-sm break-words text-text-secondary [overflow-wrap:anywhere]">
              {project.data?.name ?? "\u00a0"}
            </p>
            <h1 className="text-2xl leading-8 font-semibold text-foreground">Updates</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="h-11 md:h-9">
              <Link
                to="/app/projects/$projectId/handovers"
                params={{ projectId }}
                data-slot="updates-handovers-link"
              >
                <ArrowLeftRight aria-hidden="true" />
                Handovers
              </Link>
            </Button>
            {composer === null ? (
              <Button
                ref={writeButton}
                type="button"
                className="h-11 md:h-9"
                onClick={(event) => openComposer({ kind: "new" }, event.currentTarget)}
              >
                <Plus aria-hidden="true" />
                Write update
              </Button>
            ) : null}
          </div>
        </div>
        <p role="status" data-slot="updates-notice" className={notice === "" ? "sr-only" : "text-sm text-text-secondary"}>
          {notice}
        </p>

        <OpenBlockersSection projectId={projectId} />

        {composer !== null && source !== null ? (
          <p data-slot="decision-source" className="text-sm text-text-secondary">
            You are recording a decision from the project discussion. The message is not copied: write the decision in your
            own words. Close brings you back to the message.
          </p>
        ) : null}
        {composer !== null ? (
          <UpdateComposer
            key={composer.key}
            projectId={projectId}
            mode={composer.mode}
            onClose={closeComposer}
            onRecordSaved={(recordId) => setComposer((current) => (current === null ? null : { ...current, recordId }))}
          />
        ) : null}

        {otherDrafts.length > 0 ? (
          <DraftList
            drafts={otherDrafts}
            onOpen={(draft, trigger) => openComposer({ kind: "draft", record: draft }, trigger)}
          />
        ) : null}

        <section aria-labelledby={feedHeadingId} data-updates-section="feed" className="flex flex-col gap-4">
          <h2 id={feedHeadingId} className="text-lg leading-6 font-semibold text-foreground">
            Posted updates
          </h2>
          {feed}
        </section>
      </div>
    </main>
  );
}
