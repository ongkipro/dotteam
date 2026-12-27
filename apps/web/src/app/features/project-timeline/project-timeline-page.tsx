import { isLeader } from "@dotteam/shared";
import type { Milestone, MilestoneListResponse, PeriodKpi } from "@dotteam/shared/contracts/milestones";
import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { useMatches } from "@tanstack/react-router";
import { CircleCheck, Link2, Pencil, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ProjectProgressDisplay } from "@/components/coordination/project-progress-display";
import { DataState } from "@/components/data-state/data-state";
import { wibToday } from "@/components/execution/logic/due-date";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { useProjectMilestones } from "../../api/milestones";
import { useProject } from "../../api/projects";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";
import { useShellMe } from "../shell/use-shell-me";
import { BaselineDialog } from "./baseline-dialog";
import { BaselineHistory, OwnerApprovalRefusal } from "./baseline-history";
import { DependencySection } from "./dependency-section";
import { MilestoneTasksDialog, VerifyMilestoneDialog } from "./milestone-dialogs";
import { PeriodKpiDialog } from "./period-kpi-dialog";
import { MilestoneList, StageMap } from "./stage-map";
import { focusTriggerOr } from "./timeline-dialog";
import {
  OWNER_APPROVAL_REFUSAL,
  orderStages,
  primaryVerifyMilestoneId,
  TIMELINE_WRITABLE_LIFECYCLES,
  unfinishedRequiredTasks,
} from "./timeline-logic";

// UI-08 project Timeline tab (`ui.project-timeline`, TASK-089, AC-03, AC-05,
// AC-15, AC-17, DEC-020, DEC-024, `B03-L2-04`–`06`, `docs/spec/04` UI-08):
// project context → progress (`ProjectProgressDisplay`: a finite weighted bar
// with its baseline `vN`, or retainer period KPIs with `Unknown` actuals and no
// bar) with the next milestone and the accountable owner → the read-only
// stage map and the milestone list (one order, one selection) → the immutable
// baseline history → finish-to-start dependencies. Every write control renders
// from the server's `allowedActions`; the dependency Add follows the documented
// leader rule (the dependency list carries no project-level action). The
// project layout renders the neutral not-found for a hidden project, so this
// page never shows a hidden project's data.

/** `data-timeline-state` of the page `main`. */
export type ProjectTimelineState = "loading" | "error" | "empty" | "ready";

type OpenDialog =
  | { kind: "verify"; milestoneId: string }
  | { kind: "tasks"; milestoneId: string }
  | { kind: "baseline" }
  | { kind: "kpi"; kpiId: string | null };

function timelineState(plan: ReturnType<typeof useProjectMilestones>): ProjectTimelineState {
  if (plan.isPending) return "loading";
  if (plan.data === undefined) return "error";
  const progress = plan.data.progress;
  if (progress.reportingMode === "finite") return progress.baselineVersion === null ? "empty" : "ready";
  return progress.periodKpis.length === 0 ? "empty" : "ready";
}

export function ProjectTimelinePage({ projectId }: { projectId: string }) {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const project = useProject(projectId);

  let body: ReactNode;
  if (project.data !== undefined) {
    // The plan reads wait for the project: an unknown project shows the
    // layout's not-found, which would unmount (and abort) reads started alongside it.
    body = <TimelineContent project={project.data} routeId={routeId} />;
  } else {
    body = (
      <TimelineFrame routeId={routeId} state={project.isError ? "error" : "loading"} projectName={null}>
        {project.isError ? (
          <DataState
            state="error"
            title="The timeline could not be loaded."
            onRetry={() => void project.refetch()}
            retrying={project.isFetching}
            className="py-0"
          />
        ) : (
          <DataState state="loading" label="Loading the timeline…" rows={4} className="py-0 [&_[data-slot=skeleton]]:animate-none" />
        )}
      </TimelineFrame>
    );
  }
  return body;
}

function TimelineFrame({
  routeId,
  state,
  projectName,
  children,
}: {
  routeId: string | undefined;
  state: ProjectTimelineState;
  projectName: string | null;
  children: ReactNode;
}) {
  return (
    <main data-route-id={routeId} data-timeline-state={state} className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6">
      <div className="flex w-full max-w-5xl min-w-0 flex-col gap-8">
        <div className="flex min-w-0 flex-col gap-1">
          <p data-slot="timeline-project-name" className="text-sm break-words text-text-secondary [overflow-wrap:anywhere]">
            {projectName ?? "\u00a0"}
          </p>
          <h1 className="text-2xl leading-8 font-semibold text-foreground">Timeline</h1>
        </div>
        {children}
      </div>
    </main>
  );
}

function NextMilestoneLine({ plan, project }: { plan: MilestoneListResponse; project: ProjectDetail }) {
  return (
    <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
      {plan.progress.reportingMode === "finite" ? (
        <>
          <dt className="text-text-secondary">Next milestone</dt>
          <dd data-slot="timeline-next-milestone" className="min-w-0 break-words text-foreground [overflow-wrap:anywhere]">
            {plan.nextMilestone === null ? (
              "No active milestone."
            ) : (
              <>
                <span className="font-medium">{plan.nextMilestone.name}</span> · target{" "}
                <time dateTime={plan.nextMilestone.targetDate} className="tabular-nums">
                  {formatCalendarDate(plan.nextMilestone.targetDate)}
                </time>
              </>
            )}
          </dd>
        </>
      ) : null}
      <dt className="text-text-secondary">Accountable owner</dt>
      <dd data-slot="timeline-owner" className="min-w-0 break-words text-foreground [overflow-wrap:anywhere]">
        {project.needsOwner ? "Needs an owner" : personName(project.owner.name)}
      </dd>
      <dt className="text-text-secondary">Computed</dt>
      <dd className="text-text-secondary">
        <time dateTime={plan.computedAt} className="tabular-nums">
          {formatWibInstant(plan.computedAt)}
        </time>
      </dd>
    </dl>
  );
}

function TimelineContent({ project, routeId }: { project: ProjectDetail; routeId: string | undefined }) {
  const me = useShellMe();
  const plan = useProjectMilestones(project.id);
  const [selectedId, setSelectedId] = useState<string | null | undefined>(undefined);
  const [scrollTargetId, setScrollTargetId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [notice, setNotice] = useState("");
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const mainHeading = useRef<HTMLHeadingElement>(null);
  const progressHeadingId = useId();
  const listPrefix = useId();
  const today = wibToday();

  useEffect(() => {
    if (scrollTargetId === null) return;
    document
      .getElementById(`${listPrefix}-${scrollTargetId.replace(/[^A-Za-z0-9_-]/g, "_")}`)
      ?.scrollIntoView({ block: "nearest" });
    setScrollTargetId(null);
  }, [scrollTargetId, listPrefix]);

  const state = timelineState(plan);
  const leaderOpen = project.allowedActions.editTeams;
  const canAddDependency =
    isLeader({ id: me.user.id, role: me.membership.role, capabilities: [] }) &&
    TIMELINE_WRITABLE_LIFECYCLES.includes(project.lifecycle);

  const reloadPlan = async () => (await plan.refetch()).data;

  function open(next: OpenDialog, trigger: HTMLElement) {
    dialogTrigger.current = trigger;
    setNotice("");
    setDialog(next);
  }
  function closeDialog(isOpen: boolean) {
    if (!isOpen) setDialog(null);
  }
  const returnFocus = () => focusTriggerOr(dialogTrigger.current, mainHeading.current);

  if (plan.data === undefined) {
    return (
      <TimelineFrame routeId={routeId} state={state} projectName={project.name}>
        {plan.isError ? (
          <DataState
            state="error"
            title="The timeline could not be loaded."
            onRetry={() => void plan.refetch()}
            retrying={plan.isFetching}
            className="py-0"
          />
        ) : (
          <DataState state="loading" label="Loading the timeline…" rows={4} className="py-0 [&_[data-slot=skeleton]]:animate-none" />
        )}
      </TimelineFrame>
    );
  }

  const data = plan.data;
  const finite = data.progress.reportingMode === "finite";
  const stages = orderStages(data.milestones);
  const effectiveSelected =
    selectedId === undefined ? (data.nextMilestone?.id ?? stages[0]?.id ?? null) : selectedId;
  const selected = stages.some((stage) => stage.id === effectiveSelected) ? effectiveSelected : null;
  const baselineVersion = data.progress.reportingMode === "finite" ? data.progress.baselineVersion : null;
  const hasBaseline = baselineVersion !== null;
  const periodKpis: readonly PeriodKpi[] = data.progress.reportingMode === "retainer" ? data.progress.periodKpis : [];
  const dialogMilestone: Milestone | undefined =
    dialog?.kind === "verify" || dialog?.kind === "tasks" ? data.milestones.find((m) => m.id === dialog.milestoneId) : undefined;
  const dialogKpi = dialog?.kind === "kpi" && dialog.kpiId !== null ? periodKpis.find((kpi) => kpi.id === dialog.kpiId) : undefined;

  function selectFromMap(milestoneId: string) {
    setSelectedId(milestoneId);
    setScrollTargetId(milestoneId);
  }

  let baselineAction: ReactNode = null;
  if (finite && data.allowedActions.createBaseline) {
    baselineAction = (
      <Button
        type="button"
        variant={hasBaseline ? "outline" : "default"}
        className="h-11 md:h-9"
        onClick={(event) => open({ kind: "baseline" }, event.currentTarget)}
      >
        {hasBaseline ? <Pencil aria-hidden="true" /> : <Plus aria-hidden="true" />}
        {hasBaseline ? "Revise baseline" : "Create baseline v1"}
      </Button>
    );
  } else if (finite && leaderOpen && hasBaseline && project.requiresOwnerApproval) {
    baselineAction = <OwnerApprovalRefusal message={OWNER_APPROVAL_REFUSAL} />;
  }

  const primaryVerifyId = primaryVerifyMilestoneId(stages);
  const linkedElsewhere = new Set(
    data.milestones
      .filter((milestone) => milestone.id !== dialogMilestone?.id)
      .flatMap((milestone) => milestone.tasks.map((task) => task.taskId)),
  );

  return (
    <TimelineFrame routeId={routeId} state={state} projectName={project.name}>
      <h2 ref={mainHeading} tabIndex={-1} className="sr-only">
        Timeline of {project.name}
      </h2>
      <p role="status" data-slot="timeline-notice" className={notice === "" ? "sr-only" : "text-sm text-text-secondary"}>
        {notice}
      </p>

      <section aria-labelledby={progressHeadingId} data-timeline-section="progress" className="flex min-w-0 flex-col gap-3">
        <h2 id={progressHeadingId} className="text-lg leading-6 font-semibold text-foreground">
          Progress
        </h2>
        <div className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-background p-4">
          <ProjectProgressDisplay progress={data.progress} />
          <NextMilestoneLine plan={data} project={project} />
        </div>
        {!finite && data.allowedActions.managePeriodKpis ? (
          <div data-slot="kpi-actions" className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-11 md:h-9"
                onClick={(event) => open({ kind: "kpi", kpiId: null }, event.currentTarget)}
              >
                <Plus aria-hidden="true" />
                Add KPI
              </Button>
              {periodKpis.map((kpi) => (
                <Button
                  key={kpi.id}
                  type="button"
                  variant="ghost"
                  className="h-11 max-w-full md:h-9"
                  data-edit-kpi={kpi.id}
                  onClick={(event) => open({ kind: "kpi", kpiId: kpi.id }, event.currentTarget)}
                >
                  <Pencil aria-hidden="true" />
                  <span className="truncate">Edit {kpi.name}</span>
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        {!finite ? (
          <p className="text-sm text-text-secondary">
            A retainer has no milestone stages or percentage: each period is reported against its KPI targets.
          </p>
        ) : null}
      </section>

      {finite && stages.length > 0 ? (
        <>
          <StageMap
            stages={stages}
            today={today}
            nextMilestoneId={data.nextMilestone?.id ?? null}
            selectedId={selected}
            listPrefix={listPrefix}
            onSelect={selectFromMap}
          />
          <MilestoneList
            stages={stages}
            selectedId={selected}
            listPrefix={listPrefix}
            onSelect={setSelectedId}
            renderActions={(milestone) => {
              const openRequired = unfinishedRequiredTasks(milestone).length;
              const isPrimaryVerify = milestone.id === primaryVerifyId;
              return (
                <>
                  {milestone.status === "active" && openRequired > 0 ? (
                    <span data-slot="milestone-open-required" className="self-center text-xs text-text-secondary">
                      {openRequired} required {openRequired === 1 ? "task" : "tasks"} open
                    </span>
                  ) : null}
                  {milestone.allowedActions.editTasks ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11 md:h-9"
                      onClick={(event) => open({ kind: "tasks", milestoneId: milestone.id }, event.currentTarget)}
                    >
                      <Link2 aria-hidden="true" />
                      Edit tasks<span className="sr-only"> of {milestone.name}</span>
                    </Button>
                  ) : null}
                  {milestone.allowedActions.verify ? (
                    <Button
                      type="button"
                      variant={isPrimaryVerify ? "default" : "outline"}
                      data-verify-emphasis={isPrimaryVerify ? "primary" : "secondary"}
                      className="h-11 md:h-9"
                      onClick={(event) => open({ kind: "verify", milestoneId: milestone.id }, event.currentTarget)}
                    >
                      <CircleCheck aria-hidden="true" />
                      Verify<span className="sr-only"> {milestone.name}</span>
                    </Button>
                  ) : null}
                </>
              );
            }}
          />
        </>
      ) : null}
      {finite && stages.length === 0 ? (
        <DataState
          state="empty"
          title={hasBaseline ? "No milestones in the current baseline" : "No baseline yet"}
          description={
            hasBaseline
              ? "Revise the baseline to add milestones."
              : "Progress stays Unknown until a leader creates baseline v1 with weighted milestones."
          }
          className="py-0"
        />
      ) : null}

      {finite ? <BaselineHistory projectId={project.id} action={baselineAction} /> : null}

      <DependencySection projectId={project.id} canAdd={canAddDependency} />

      {dialog?.kind === "verify" && dialogMilestone !== undefined ? (
        <VerifyMilestoneDialog
          projectId={project.id}
          milestone={dialogMilestone}
          open
          onOpenChange={closeDialog}
          reloadPlan={reloadPlan}
          returnFocus={returnFocus}
          onVerified={(name) => setNotice(`${name} verified.`)}
        />
      ) : null}
      {dialog?.kind === "tasks" && dialogMilestone !== undefined ? (
        <MilestoneTasksDialog
          projectId={project.id}
          milestone={dialogMilestone}
          linkedElsewhere={linkedElsewhere}
          open
          onOpenChange={closeDialog}
          reloadPlan={reloadPlan}
          returnFocus={returnFocus}
          onSaved={(name) => setNotice(`Linked tasks of ${name} saved.`)}
        />
      ) : null}
      {dialog?.kind === "baseline" ? (
        <BaselineDialog
          projectId={project.id}
          mode={hasBaseline ? "revision" : "initial"}
          currentVersion={baselineVersion}
          milestones={data.milestones}
          projectVersion={data.projectVersion}
          requiresOwnerApproval={project.requiresOwnerApproval}
          open
          onOpenChange={closeDialog}
          reloadPlan={reloadPlan}
          returnFocus={returnFocus}
          onCreated={(version) => setNotice(`Baseline v${version} saved.`)}
        />
      ) : null}
      {dialog?.kind === "kpi" && (dialog.kpiId === null || dialogKpi !== undefined) ? (
        <PeriodKpiDialog
          projectId={project.id}
          kpi={dialogKpi ?? null}
          open
          onOpenChange={closeDialog}
          reloadPlan={reloadPlan}
          returnFocus={returnFocus}
          onSaved={(name) => setNotice(`KPI ${name} saved.`)}
        />
      ) : null}
    </TimelineFrame>
  );
}
