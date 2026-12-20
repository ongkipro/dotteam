import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { PROJECT_LIFECYCLE_LABELS } from "@dotteam/shared";
import { UserRoundX } from "lucide-react";
import { useId, type ReactNode, type Ref } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatWibInstant } from "../../lib/format";
import {
  displayName,
  formatCadence,
  formatOptionalCalendarDate,
  REPORTING_MODE_LABELS,
  UNKNOWN_BASIS,
  UNKNOWN_VALUE,
} from "./project-format";

// Read-only sections of the UI-03 Project Overview (TASK-046): header,
// needs-owner notice, health and progress, brief and details. Identity,
// owner, lifecycle and health are separate labelled values, never one badge.

const PROPERTY_GRID = "grid grid-cols-1 gap-x-6 gap-y-4 md:grid-cols-2 lg:grid-cols-3";

function Property({
  label,
  children,
  valueRef,
  name,
}: {
  label: string;
  children: ReactNode;
  valueRef?: Ref<HTMLElement>;
  /** `data-property` hook for tests and the UI gate. */
  name: string;
}) {
  return (
    <div data-property={name} className="flex min-w-0 flex-col gap-1">
      <dt className="text-sm text-text-secondary">{label}</dt>
      <dd
        ref={valueRef}
        tabIndex={valueRef ? -1 : undefined}
        className="min-w-0 font-medium break-words text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {children}
      </dd>
    </div>
  );
}

export function ProjectHeader({
  project,
  ownerValueRef,
  notice,
}: {
  project: ProjectDetail;
  /** Receives focus after the accountable owner changes (the Assign button is gone). */
  ownerValueRef: Ref<HTMLElement>;
  /** The needs-owner notice: under the name, so its action stays above the fold at 390 px. */
  notice: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-start gap-2">
        <h1 className="max-w-full text-2xl font-bold tracking-[-0.02em] break-words text-foreground">
          {project.name}
        </h1>
        {project.requiresOwnerApproval ? (
          <Badge variant="outline" data-slot="owner-approval-label" className="text-sm md:text-xs">
            Requires owner approval
          </Badge>
        ) : null}
      </div>
      {notice}
      <dl className={PROPERTY_GRID}>
        <Property name="lifecycle" label="Lifecycle">
          {PROJECT_LIFECYCLE_LABELS[project.lifecycle]}
        </Property>
        <Property name="owner" label="Accountable owner" valueRef={ownerValueRef}>
          {displayName(project.owner.name)}
          {project.needsOwner ? (
            <span className="block font-normal text-text-secondary">Needs a new owner</span>
          ) : null}
        </Property>
        <Property name="teams" label={project.teams.length === 1 ? "Team" : "Teams"}>
          {project.teams.map((team) => team.name).join(", ")}
        </Property>
        <Property name="reporting-mode" label="Reporting mode">
          {REPORTING_MODE_LABELS[project.reportingMode]}
        </Property>
        <Property name="start-date" label="Start date">
          <time dateTime={project.startDate ?? undefined}>{formatOptionalCalendarDate(project.startDate)}</time>
        </Property>
        <Property name="target-date" label="Target date">
          <time dateTime={project.targetDate ?? undefined}>{formatOptionalCalendarDate(project.targetDate)}</time>
        </Property>
      </dl>
    </div>
  );
}

/**
 * Shown to everyone who can see a project that needs an accountable owner;
 * only `owner` gets the Assign owner action (TASK-051 is `owner`-only).
 */
export function NeedsOwnerNotice({
  project,
  onAssign,
  assignOpen,
  assignButtonRef,
}: {
  project: ProjectDetail;
  /** Present for `owner` only: opens the Assign owner dialog. */
  onAssign?: () => void;
  assignOpen: boolean;
  assignButtonRef: Ref<HTMLButtonElement>;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      data-slot="needs-owner-notice"
      className="flex flex-col gap-3 rounded-lg border border-border p-4 md:flex-row md:items-start"
    >
      <div className="flex min-w-0 flex-1 gap-3">
        <UserRoundX aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning-text" />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id={headingId} className="text-base font-semibold text-foreground">
            Needs an accountable owner
          </h2>
          <p className="break-words text-text-secondary">
            {displayName(project.owner.name)} can no longer act as accountable owner.{" "}
            {onAssign
              ? "Assign an eligible leader to clear this notice."
              : "Only the workspace owner can assign a new accountable owner."}
          </p>
        </div>
      </div>
      {onAssign ? (
        <Button
          ref={assignButtonRef}
          type="button"
          onClick={onAssign}
          aria-haspopup="dialog"
          aria-expanded={assignOpen}
          className="h-11 self-start md:h-9"
        >
          Assign owner
        </Button>
      ) : null}
    </section>
  );
}

/**
 * Health and progress (Batch 01): no milestone or period KPI records exist,
 * so both are `Unknown` with the basis of the project's reporting mode. No
 * percentage, bar or status color is ever shown without a verified basis.
 */
export function HealthAndProgress({ project }: { project: ProjectDetail }) {
  const headingId = useId();
  const basis = UNKNOWN_BASIS[project.reportingMode];
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-base font-semibold text-foreground">
        Health and progress
      </h2>
      <dl className={PROPERTY_GRID}>
        <Property name="health" label="Health">
          {UNKNOWN_VALUE}
          <span className="block font-normal text-text-secondary">{basis}</span>
        </Property>
        <Property name="progress" label="Progress">
          {UNKNOWN_VALUE}
          <span className="block font-normal text-text-secondary">{basis}</span>
        </Property>
      </dl>
    </section>
  );
}

export function ProjectBrief({ project }: { project: ProjectDetail }) {
  const headingId = useId();
  const brief = project.brief.trim();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-base font-semibold text-foreground">
        Brief
      </h2>
      {brief === "" ? (
        <DataState
          state="empty"
          title="No brief yet"
          description="No brief has been written for this project."
          className="py-0"
        />
      ) : (
        <p className="max-w-prose break-words whitespace-pre-wrap text-foreground">{project.brief}</p>
      )}
    </section>
  );
}

export function ProjectDetails({ project }: { project: ProjectDetail }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-base font-semibold text-foreground">
        Details
      </h2>
      <dl className={PROPERTY_GRID}>
        <Property name="update-cadence" label="Client update cadence">
          {formatCadence(project.publicationCadenceDays)}
        </Property>
        <Property name="created" label="Created">
          <time dateTime={project.createdAt}>{formatWibInstant(project.createdAt)}</time>
        </Property>
        <Property name="updated" label="Last updated">
          <time dateTime={project.updatedAt}>{formatWibInstant(project.updatedAt)}</time>
        </Property>
      </dl>
    </section>
  );
}
