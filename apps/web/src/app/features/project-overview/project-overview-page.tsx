import type { ProjectLifecycleAction } from "@dotteam/shared/contracts/projects";
import { useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useProject } from "../../api/projects";
import { useShellMe } from "../shell/use-shell-me";
import { AssignOwnerDialog } from "./assign-owner-dialog";
import { HealthOverrideDialog } from "./health-override-dialog";
import { LIFECYCLE_ACTION_LABELS, LifecycleDialog } from "./lifecycle-dialog";
import { HealthAndProgress } from "./project-health-progress";
import { NeedsOwnerNotice, ProjectBrief, ProjectDetails, ProjectHeader } from "./project-summary";
import { ProjectTeamsDialog } from "./project-teams-dialog";

// UI-03 Project Overview (`ui.project-overview`): the index tab of the
// project layout (TASK-055), reading the TASK-039 project detail hook.
// States: loading, error with a user-initiated retry, and the overview. A
// hidden or absent id (`404`) never reaches this page: the project layout
// renders the neutral not-found instead. Batch 01 (TASK-046) has the
// `owner`-only Assign owner on a project that needs an owner. Batch 03
// (TASK-092) adds live health with the leader 7-day override, progress and
// the next milestone, and the leader lifecycle and participating-teams
// dialogs. Every action renders only from the server's `allowedActions`, so
// Staff (and anyone on a closed project) see no leader control.

export type ProjectOverviewState = "loading" | "error" | "ready";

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

/** Focuses `trigger` when it is still on the page, else `fallback`. */
function focusTriggerOr(trigger: HTMLElement | null, fallback: HTMLElement | null): void {
  (trigger?.isConnected ? trigger : fallback)?.focus();
}

/** Forward actions read as the primary button; the rest stay outline. */
const PRIMARY_LIFECYCLE_ACTIONS: ReadonlySet<ProjectLifecycleAction> = new Set(["start", "resume", "complete"]);

export function ProjectOverviewPage({ projectId, routeId }: { projectId: string; routeId: string }) {
  const me = useShellMe();
  const projectQuery = useProject(projectId);
  const [assignOpen, setAssignOpen] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [teamsOpen, setTeamsOpen] = useState(false);
  const [lifecycle, setLifecycle] = useState<{ action: ProjectLifecycleAction; open: boolean }>({
    action: "start",
    open: false,
  });
  const ownerValueRef = useRef<HTMLElement>(null);
  const lifecycleValueRef = useRef<HTMLElement>(null);
  const assignButtonRef = useRef<HTMLButtonElement>(null);
  const overrideButtonRef = useRef<HTMLButtonElement>(null);
  const teamsButtonRef = useRef<HTMLButtonElement>(null);
  const lifecycleTrigger = useRef<HTMLButtonElement | null>(null);
  const project = projectQuery.data;
  // A failed refetch keeps the cached (stale) detail: report it as no reload rather than as fresh data.
  const reloadProject = async () => {
    const result = await projectQuery.refetch();
    return result.isError ? undefined : result.data;
  };

  if (project === undefined) {
    if (projectQuery.isError) {
      return (
        <PageMain routeId={routeId} state="error">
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
        <OverviewSkeleton />
      </PageMain>
    );
  }

  const canAssign = me.membership.role === "owner" && !CLOSED_LIFECYCLES.has(project.lifecycle);
  // The project got an owner (here or elsewhere): the dialog has closed for good.
  if (assignOpen && !project.needsOwner) {
    setAssignOpen(false);
  }

  const allowed = project.allowedActions;
  const actions =
    allowed.lifecycle.length > 0 || allowed.editTeams ? (
      <div role="group" aria-label="Project actions" data-slot="project-actions" className="flex flex-wrap gap-2">
        {allowed.lifecycle.map((action) => (
          <Button
            key={action}
            type="button"
            data-lifecycle-action={action}
            variant={PRIMARY_LIFECYCLE_ACTIONS.has(action) ? "default" : "outline"}
            aria-haspopup="dialog"
            className="h-11 md:h-9"
            onClick={(event) => {
              lifecycleTrigger.current = event.currentTarget;
              setLifecycle({ action, open: true });
            }}
          >
            {LIFECYCLE_ACTION_LABELS[action]}
          </Button>
        ))}
        {allowed.editTeams ? (
          <Button
            ref={teamsButtonRef}
            type="button"
            variant="outline"
            aria-haspopup="dialog"
            aria-expanded={teamsOpen}
            className="h-11 md:h-9"
            onClick={() => setTeamsOpen(true)}
          >
            Manage teams
          </Button>
        ) : null}
      </div>
    ) : null;

  return (
    <PageMain routeId={routeId} state="ready">
      <ProjectHeader
        project={project}
        ownerValueRef={ownerValueRef}
        lifecycleValueRef={lifecycleValueRef}
        actions={actions}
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
          reloadProject={async () => (await reloadProject())?.version}
          triggerRef={assignButtonRef}
          onOwnerResolved={() => ownerValueRef.current?.focus()}
        />
      ) : null}
      <LifecycleDialog
        project={project}
        action={lifecycle.action}
        open={lifecycle.open}
        onOpenChange={(open) => setLifecycle((current) => ({ ...current, open }))}
        reloadProject={reloadProject}
        returnFocus={() => focusTriggerOr(lifecycleTrigger.current, lifecycleValueRef.current)}
      />
      {allowed.editTeams || teamsOpen ? (
        <ProjectTeamsDialog
          project={project}
          open={teamsOpen}
          onOpenChange={setTeamsOpen}
          reloadProject={reloadProject}
          returnFocus={() => focusTriggerOr(teamsButtonRef.current, lifecycleValueRef.current)}
          callerOwnsProject={me.membership.role === "owner" || project.owner.id === me.user.id}
        />
      ) : null}
      <HealthAndProgress
        project={project}
        onOverride={allowed.overrideHealth ? () => setOverrideOpen(true) : undefined}
        overrideOpen={overrideOpen}
        overrideButtonRef={overrideButtonRef}
      />
      {allowed.overrideHealth || overrideOpen ? (
        <HealthOverrideDialog
          project={project}
          open={overrideOpen}
          onOpenChange={setOverrideOpen}
          reloadProject={reloadProject}
          returnFocus={() => focusTriggerOr(overrideButtonRef.current, lifecycleValueRef.current)}
        />
      ) : null}
      <ProjectBrief project={project} />
      <ProjectDetails project={project} />
    </PageMain>
  );
}
