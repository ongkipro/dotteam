import type { ProjectUpdate } from "@dotteam/shared/contracts/updates";
import { Link } from "@tanstack/react-router";
import { ChevronRight, History, MessageSquare, PencilLine } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CommentThread } from "@/components/execution/comment-thread";
import { personName } from "@/components/execution/logic/task-labels";
import { TaskStatusLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useUpdate } from "../../api/updates";
import { formatWibInstant } from "../../lib/format";
import { UpdateCommentAssignment } from "./update-comment-assignment";
import { UpdateComposer, type UpdateComposerOutcome } from "./update-composer";
import { AmendedLabel, isAmended, PlainText, updatePeriodText } from "./update-display";

// One posted update in the UI-04 feed and the `/app/updates` roll-up
// (`ui.project-updates`): author, posted time and period, "Amended" with the
// revision history on request, the summary, completed tasks as live links to
// UI-06, active work, next steps and the comment thread (the kit's
// `CommentThread`, opened on request so a long feed loads no comment pages it
// does not show). Its author may amend it in place. On the project Updates
// tab each top-level comment carries its assignment (TASK-093, `B03-L2-10`)
// through the thread's `renderThreadFooter` slot.

function EntryPart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-sm font-medium text-text-secondary">{title}</h4>
      {children}
    </div>
  );
}

function UpdateRevisions({ updateId, id }: { updateId: string; id: string }) {
  const detail = useUpdate(updateId);
  if (detail.isPending) {
    return (
      <div id={id} data-slot="data-state" data-status="loading" aria-busy="true" className="flex flex-col gap-2">
        <span role="status" className="sr-only">
          Loading revisions…
        </span>
        <Skeleton aria-hidden="true" className="h-12 w-full animate-none" />
      </div>
    );
  }
  if (detail.isError) {
    return (
      <div id={id} role="alert" className="flex flex-col items-start gap-2">
        <p className="text-sm text-foreground">Revisions could not be loaded.</p>
        <Button type="button" variant="outline" className="h-11 md:h-9" onClick={() => void detail.refetch()}>
          Retry
        </Button>
      </div>
    );
  }
  const { revisions, revisionCount } = detail.data.update;
  return (
    <div id={id} className="flex flex-col gap-2">
      <ol data-slot="update-revisions" aria-label="Revisions, newest first" className="flex flex-col gap-3 border-s border-border ps-4">
        {revisions.map((revision) => (
          <li key={revision.revisionNumber} data-revision={revision.revisionNumber} className="flex flex-col gap-1 text-sm">
            <p className="text-text-secondary">
              <span className="font-medium text-foreground">
                {revision.revisionNumber === 1 ? "Posted" : `Revision ${revision.revisionNumber}`}
              </span>{" "}
              ·{" "}
              <time dateTime={revision.createdAt} className="tabular-nums">
                {formatWibInstant(revision.createdAt)}
              </time>{" "}
              · {updatePeriodText(revision)}
            </p>
            <PlainText text={revision.summary} />
            {revision.activeWork !== "" ? <PlainText text={`Active work: ${revision.activeWork}`} className="text-text-secondary" /> : null}
            {revision.nextSteps !== "" ? <PlainText text={`Next steps: ${revision.nextSteps}`} className="text-text-secondary" /> : null}
          </li>
        ))}
      </ol>
      {revisionCount > revisions.length ? (
        <p className="text-sm text-text-secondary">Showing the {revisions.length} newest of {revisionCount} revisions.</p>
      ) : null}
    </div>
  );
}

export function UpdateEntry({
  update,
  showProject = false,
  canAmend = false,
  assignableComments = false,
  onAmended,
}: {
  update: ProjectUpdate;
  /** The roll-up names the project above each update. */
  showProject?: boolean;
  /** The signed-in member wrote it (the server decides; this only offers the action). */
  canAmend?: boolean;
  /** Renders each comment's assignment bar (the project Updates tab); the server's `allowedActions` decide the actions. */
  assignableComments?: boolean;
  onAmended?: () => void;
}) {
  const [amending, setAmending] = useState(false);
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const amendButton = useRef<HTMLButtonElement>(null);
  // Focus returns to Amend once it is rendered again (after the composer closed
  // and the refetched update arrived), not on a fixed frame that can come first.
  const [focusAmend, setFocusAmend] = useState(false);
  const ids = useId();
  const headingId = `${ids}-heading`;

  useEffect(() => {
    if (!focusAmend || amending) return;
    if (!canAmend) {
      setFocusAmend(false);
      return;
    }
    if (amendButton.current === null) return;
    amendButton.current.focus();
    setFocusAmend(false);
  }, [focusAmend, amending, canAmend, update]);

  function closeComposer(outcome: UpdateComposerOutcome) {
    setAmending(false);
    setFocusAmend(true);
    if (outcome === "amended") onAmended?.();
  }

  return (
    <article
      data-update-id={update.id}
      data-update-amended={isAmended(update) ? "true" : "false"}
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-3 py-5 first:pt-0"
    >
      <div className="flex flex-col gap-1">
        {showProject ? (
          <Link
            to="/app/projects/$projectId/updates"
            params={{ projectId: update.project.id }}
            data-slot="update-project"
            className="inline-flex min-h-6 items-center self-start rounded-sm text-sm font-medium text-brand underline underline-offset-4 outline-none hover:text-brand-hover focus-visible:ring-2 focus-visible:ring-ring"
          >
            {update.project.name}
          </Link>
        ) : null}
        <h3 id={headingId} className="text-base leading-6 font-semibold text-foreground">
          <span data-slot="update-author">{personName(update.author.name)}</span>
          <span className="font-normal text-text-secondary"> · {updatePeriodText(update)}</span>
        </h3>
        <p className="flex flex-wrap items-baseline gap-x-3 text-sm text-text-secondary">
          {update.postedAt !== null ? (
            <span>
              Posted{" "}
              <time dateTime={update.postedAt} className="tabular-nums">
                {formatWibInstant(update.postedAt)}
              </time>
            </span>
          ) : null}
          {update.amendedAt !== null ? <AmendedLabel amendedAt={update.amendedAt} /> : null}
        </p>
      </div>

      {amending ? (
        <UpdateComposer projectId={update.project.id} mode={{ kind: "amend", record: update }} onClose={closeComposer} />
      ) : (
        <>
          <PlainText slot="update-summary" text={update.summary} />
          {update.completedTasks.length > 0 ? (
            <EntryPart title="Completed">
              <ul data-slot="update-completed" className="flex flex-col gap-2">
                {update.completedTasks.map((task) => (
                  <li key={task.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
                    <Link
                      to="/app/tasks/$taskId"
                      params={{ taskId: task.id }}
                      className="inline-flex min-h-11 items-center rounded-sm font-medium break-words text-brand underline-offset-4 outline-none [overflow-wrap:anywhere] hover:text-brand-hover hover:underline focus-visible:text-brand-hover focus-visible:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-6"
                    >
                      {task.title}
                      <ChevronRight aria-hidden="true" className="ms-0.5 size-3.5 shrink-0 text-brand/75" />
                    </Link>
                    <TaskStatusLabel status={task.status} className="text-sm" />
                  </li>
                ))}
              </ul>
            </EntryPart>
          ) : null}
          {update.activeWork !== "" ? (
            <EntryPart title="Active work">
              <PlainText text={update.activeWork} />
            </EntryPart>
          ) : null}
          {update.nextSteps !== "" ? (
            <EntryPart title="Next steps">
              <PlainText text={update.nextSteps} />
            </EntryPart>
          ) : null}
        </>
      )}

      <div className="flex flex-wrap gap-2">
        {canAmend && !amending ? (
          <Button
            ref={amendButton}
            type="button"
            variant="ghost"
            size="sm"
            className="h-11 md:h-8"
            onClick={() => setAmending(true)}
          >
            <PencilLine aria-hidden="true" />
            Amend
          </Button>
        ) : null}
        {isAmended(update) ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-11 md:h-8"
            aria-expanded={revisionsOpen}
            aria-controls={`${ids}-revisions`}
            onClick={() => setRevisionsOpen((open) => !open)}
          >
            <History aria-hidden="true" />
            {revisionsOpen ? "Hide revisions" : `Revisions (${update.revisionCount})`}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-11 md:h-8"
          aria-expanded={commentsOpen}
          aria-controls={`${ids}-comments`}
          onClick={() => setCommentsOpen((open) => !open)}
        >
          <MessageSquare aria-hidden="true" />
          {commentsOpen ? "Hide comments" : "Comments"}
        </Button>
      </div>
      {revisionsOpen ? <UpdateRevisions updateId={update.id} id={`${ids}-revisions`} /> : null}
      {commentsOpen ? (
        <div id={`${ids}-comments`}>
          <CommentThread
            parent={{ kind: "update", updateId: update.id }}
            projectId={update.project.id}
            renderThreadFooter={
              assignableComments
                ? (thread) => (
                    <UpdateCommentAssignment thread={thread} updateId={update.id} projectId={update.project.id} />
                  )
                : undefined
            }
          />
        </div>
      ) : null}
    </article>
  );
}
