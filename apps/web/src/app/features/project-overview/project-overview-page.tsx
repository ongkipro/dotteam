import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "../../api/client";
import { useProject } from "../../api/projects";
import { useShellMe } from "../shell/use-shell-me";
import { AssignOwnerDialog } from "./assign-owner-dialog";
import {
  HealthAndProgress,
  NeedsOwnerNotice,
  ProjectBrief,
  ProjectDetails,
  ProjectHeader,
} from "./project-summary";

// UI-03 Project Overview, Batch 01 slice (`ui.project-overview`, TASK-046):
// reads the TASK-039 project detail hook. States: loading, not found (a hidden
// or absent id, the same neutral `404` that never echoes the id), error with a
// user-initiated retry, and the overview. The only action is the `owner`-only
// Assign owner on a project that needs an owner; there is no edit or
// lifecycle action in Batch 01.

export type ProjectOverviewState = "loading" | "not-found" | "error" | "ready";

const CLOSED_LIFECYCLES = new Set(["completed", "canceled"]);

function PageMain({
  routeId,
  state,
  children,
}: {
  routeId: string;
  state: ProjectOverviewState;
  children: ReactNode;
}) {
  return (
    <main
      data-route-id={routeId}
      data-project-state={state}
      className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6"
    >
      <div className="flex w-full max-w-5xl flex-col gap-6">{children}</div>
    </main>
  );
}

function BackToProjects() {
  return (
    <Link
      to="/app/projects"
      className="-ms-1 inline-flex min-h-11 items-center gap-1 self-start rounded-md px-1 text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      Projects
    </Link>
  );
}

/**
 * Skeleton blocks stay still: an endless pulse is moving content with no
 * pause control (WCAG 2.2.2, the UI gate's `loop-pause`).
 */
const STILL_SKELETON = "animate-none";

/** Skeleton shaped like the overview: title, property grid, sections. No values. */
function OverviewSkeleton() {
  return (
    <div data-slot="data-state" data-status="loading" aria-busy="true" className="flex flex-col gap-6">
      <span role="status" aria-live="polite" className="sr-only">
        Loading project…
      </span>
      <Skeleton aria-hidden="true" className={`h-8 w-2/3 ${STILL_SKELETON}`} />
      <div aria-hidden="true" className="grid grid-cols-1 gap-x-6 gap-y-4 md:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex flex-col gap-1">
            <Skeleton className={`h-4 w-24 ${STILL_SKELETON}`} />
            <Skeleton className={`h-5 w-40 max-w-full ${STILL_SKELETON}`} />
          </div>
        ))}
      </div>
      <Skeleton aria-hidden="true" className={`h-5 w-48 ${STILL_SKELETON}`} />
      <Skeleton aria-hidden="true" className={`h-16 w-full ${STILL_SKELETON}`} />
    </div>
  );
}

export function ProjectOverviewPage({ projectId, routeId }: { projectId: string; routeId: string }) {
  const me = useShellMe();
  const projectQuery = useProject(projectId);
  const [assignOpen, setAssignOpen] = useState(false);
  const ownerValueRef = useRef<HTMLElement>(null);
  const assignButtonRef = useRef<HTMLButtonElement>(null);
  const project = projectQuery.data;

  if (project === undefined) {
    if (projectQuery.isError) {
      if (projectQuery.error instanceof ApiError && projectQuery.error.code === "NOT_FOUND") {
        return (
          <PageMain routeId={routeId} state="not-found">
            <BackToProjects />
            <h1 className="sr-only">Project</h1>
            <DataState
              state="not-available"
              title="This project is not available."
              description="It may not exist, or you may not have access to it."
              className="py-0"
            />
          </PageMain>
        );
      }
      return (
        <PageMain routeId={routeId} state="error">
          <BackToProjects />
          <h1 className="sr-only">Project</h1>
          <DataState
            state="error"
            title="This project could not be loaded."
            onRetry={() => void projectQuery.refetch()}
            retrying={projectQuery.isFetching}
            className="py-0"
          />
        </PageMain>
      );
    }
    return (
      <PageMain routeId={routeId} state="loading">
        <BackToProjects />
        <OverviewSkeleton />
      </PageMain>
    );
  }

  const canAssign = me.membership.role === "owner" && !CLOSED_LIFECYCLES.has(project.lifecycle);
  // The project got an owner (here or elsewhere): the dialog has closed for good.
  if (assignOpen && !project.needsOwner) {
    setAssignOpen(false);
  }

  return (
    <PageMain routeId={routeId} state="ready">
      <BackToProjects />
      <ProjectHeader
        project={project}
        ownerValueRef={ownerValueRef}
        notice={
          project.needsOwner ? (
            <NeedsOwnerNotice
              project={project}
              assignOpen={assignOpen}
              assignButtonRef={assignButtonRef}
              onAssign={canAssign ? () => setAssignOpen(true) : undefined}
            />
          ) : null
        }
      />
      {canAssign ? (
        <AssignOwnerDialog
          project={project}
          open={assignOpen && project.needsOwner}
          onOpenChange={setAssignOpen}
          reloadProject={async () => (await projectQuery.refetch()).data?.version}
          triggerRef={assignButtonRef}
          onOwnerResolved={() => ownerValueRef.current?.focus()}
        />
      ) : null}
      <HealthAndProgress project={project} />
      <ProjectBrief project={project} />
      <ProjectDetails project={project} />
    </PageMain>
  );
}
