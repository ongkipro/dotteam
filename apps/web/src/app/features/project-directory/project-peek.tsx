import type { ProjectListItem } from "@dotteam/shared/contracts/projects";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ProjectHealthBadge } from "@/components/coordination/project-health-badge";
import { ProjectProgressDisplay } from "@/components/coordination/project-progress-display";
import { useProject } from "../../api/projects";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";
import {
  BOUNDED_LOADING_PULSE,
  lifecycleLabel,
  NOT_SET,
  REPORTING_MODE_LABELS,
  teamNames,
} from "./project-display";
import { NextMilestoneText } from "./project-plan-cells";

// UI-02 peek: a right `Sheet` over the directory (full width below 768 px)
// with the project's full live health (override reason and expiry
// included), progress, next milestone, owner, teams, dates and brief, and
// "Open project" (TASK-092). The
// list stays underneath, so closing it keeps search, filters and scroll; focus
// returns to the row or card that opened it.

function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-xs font-medium text-text-secondary">{label}</dt>
      <dd className="text-sm text-foreground [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function CalendarDate({ value }: { value: string | null }) {
  return value === null ? (
    <span className="text-text-muted">{NOT_SET}</span>
  ) : (
    <time dateTime={value} className="tabular-nums">
      {formatCalendarDate(value)}
    </time>
  );
}

/** The brief comes from the project detail (the list row has none). */
function ProjectBrief({ projectId }: { projectId: string }) {
  const detail = useProject(projectId);
  if (detail.isPending) {
    return (
      <DataState state="loading" label="Loading the brief…" rows={2} className={`py-1 ${BOUNDED_LOADING_PULSE}`} />
    );
  }
  if (detail.isError) {
    return (
      <DataState
        state="error"
        title="The brief could not be loaded."
        onRetry={() => void detail.refetch()}
        retrying={detail.isFetching}
        className="py-1"
      />
    );
  }
  if (detail.data.brief.trim() === "") {
    return <p className="text-sm text-text-muted">No brief yet.</p>;
  }
  return (
    <p className="text-sm whitespace-pre-line text-foreground [overflow-wrap:anywhere]">{detail.data.brief}</p>
  );
}

export function ProjectPeek({
  project,
  open,
  onClose,
  onCloseAutoFocus,
}: {
  /** The project shown; kept while the sheet closes. */
  project: ProjectListItem | null;
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  return (
    <Sheet open={open && project !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
      {project ? (
        <SheetContent
          side="right"
          data-project-peek=""
          onCloseAutoFocus={onCloseAutoFocus}
          className="w-full gap-0 sm:max-w-md [&>button:last-child]:inset-e-2 [&>button:last-child]:top-3 [&>button:last-child]:rounded-md [&>button:last-child]:p-2.5"
        >
          <SheetHeader className="border-b border-border pe-14">
            <SheetTitle className="text-lg leading-6 [overflow-wrap:anywhere]">{project.name}</SheetTitle>
            <SheetDescription className="text-text-secondary">
              {lifecycleLabel(project.lifecycle)} project
            </SheetDescription>
            {project.archivedAt !== null ? (
              <Badge variant="outline" data-slot="archived-badge">
                Archived
              </Badge>
            ) : null}
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4">
            <dl className="grid gap-4">
              <Property label="Health">
                <ProjectHealthBadge health={project.health} />
              </Property>
              <Property label="Progress">
                <ProjectProgressDisplay progress={project.progress} />
              </Property>
              <Property label="Next milestone">
                <NextMilestoneText milestone={project.nextMilestone} layout="inline" />
              </Property>
              <Property label="Accountable owner">
                {project.owner.name}
                {project.needsOwner ? (
                  <span className="block text-xs font-medium text-warning-text">
                    Needs owner: a new accountable owner must be assigned.
                  </span>
                ) : null}
              </Property>
              <Property label="Teams">{teamNames(project)}</Property>
              <div className="grid grid-cols-2 gap-4">
                <Property label="Start date">
                  <CalendarDate value={project.startDate} />
                </Property>
                <Property label="Target date">
                  <CalendarDate value={project.targetDate} />
                </Property>
              </div>
              <Property label="Reporting">{REPORTING_MODE_LABELS[project.reportingMode]}</Property>
              <Property label="Updated">
                <time dateTime={project.updatedAt} className="tabular-nums">
                  {formatWibInstant(project.updatedAt)}
                </time>
              </Property>
            </dl>
            <section aria-label="Brief" className="grid gap-1.5">
              <h3 className="text-xs font-medium text-text-secondary">Brief</h3>
              <ProjectBrief projectId={project.id} />
            </section>
          </div>
          <SheetFooter className="border-t border-border">
            <Button asChild className="h-11 w-full md:h-9">
              <Link to="/app/projects/$projectId" params={{ projectId: project.id }}>
                Open project
              </Link>
            </Button>
          </SheetFooter>
        </SheetContent>
      ) : null}
    </Sheet>
  );
}
