import type { Baseline } from "@dotteam/shared/contracts/milestones";
import { ChevronDown, Lock } from "lucide-react";
import { useId, type ReactNode } from "react";
import { milestoneStatusLabel } from "@/components/coordination/logic/milestone";
import { formatProgressPercent, PROGRESS_UNKNOWN_REASONS, UNKNOWN_VALUE } from "@/components/coordination/logic/progress";
import { DataState } from "@/components/data-state/data-state";
import { personName } from "@/components/execution/logic/task-labels";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useProjectBaselines } from "../../api/milestones";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";

// Immutable baseline history of the Timeline tab (`ui.project-timeline`,
// TASK-089, `B03-L2-04`, AC-05): every version newest first with who saved it,
// when and why (`v1` has no reason), its own progress at that version's
// weights with today's verification, and its milestones on demand. The
// history is read-only; `action` holds the screen's Create or Revise control,
// or the owner-approval refusal for a Director or CTO.

function versionProgressText(baseline: Baseline): string {
  return baseline.progress.kind === "known"
    ? `${formatProgressPercent(baseline.progress.percent)} at this version's weights`
    : `${UNKNOWN_VALUE}: ${PROGRESS_UNKNOWN_REASONS[baseline.progress.reason]}`;
}

function BaselineEntry({ baseline, current }: { baseline: Baseline; current: boolean }) {
  return (
    <li
      data-baseline-version={baseline.version}
      data-baseline-current={current}
      className="flex min-w-0 flex-col gap-2 px-4 py-3 text-sm"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-semibold text-foreground tabular-nums">v{baseline.version}</span>
        {current ? <span className="font-medium text-foreground">Current</span> : <span className="text-text-secondary">Earlier version</span>}
        <span data-slot="baseline-progress" className="text-text-secondary tabular-nums">
          {versionProgressText(baseline)}
        </span>
      </div>
      <p className="text-text-secondary">
        Saved by {personName(baseline.createdBy.name)}{" "}
        <time dateTime={baseline.createdAt} className="tabular-nums">
          {formatWibInstant(baseline.createdAt)}
        </time>
      </p>
      <p data-slot="baseline-reason" className="break-words text-foreground [overflow-wrap:anywhere]">
        {baseline.reason === null ? "Initial baseline." : `Reason: ${baseline.reason}`}
      </p>
      <details className="group">
        <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:min-h-8 [&::-webkit-details-marker]:hidden">
          <ChevronDown aria-hidden="true" className="size-4 group-open:rotate-180" />
          {baseline.milestones.length} milestone{baseline.milestones.length === 1 ? "" : "s"} in v{baseline.version}
        </summary>
        <Table aria-label={`Milestones in baseline v${baseline.version}`}>
          <TableHeader>
            <TableRow>
              <TableHead>Milestone</TableHead>
              <TableHead className="text-end">Weight</TableHead>
              <TableHead>Target</TableHead>
              <TableHead>Status now</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {baseline.milestones.map((milestone) => (
              <TableRow key={milestone.id} data-baseline-milestone={milestone.id}>
                <TableCell className="font-medium whitespace-normal text-foreground [overflow-wrap:anywhere]">{milestone.name}</TableCell>
                <TableCell className="text-end tabular-nums">{milestone.weight}</TableCell>
                <TableCell className="tabular-nums">{formatCalendarDate(milestone.targetDate)}</TableCell>
                <TableCell>{milestoneStatusLabel(milestone.status)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </details>
    </li>
  );
}

export function OwnerApprovalRefusal({ message }: { message: string }) {
  return (
    <p data-slot="owner-approval-refusal" className="inline-flex items-start gap-2 text-sm text-text-secondary">
      <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>{message}</span>
    </p>
  );
}

export function BaselineHistory({ projectId, action }: { projectId: string; action: ReactNode }) {
  const headingId = useId();
  const baselines = useProjectBaselines(projectId);
  let content: ReactNode;
  if (baselines.isPending) {
    content = <DataState state="loading" label="Loading baseline history…" rows={2} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  } else if (baselines.isError && baselines.data === undefined) {
    content = (
      <DataState
        state="error"
        title="Baseline history could not be loaded."
        onRetry={() => void baselines.refetch()}
        retrying={baselines.isFetching}
        className="py-0"
      />
    );
  } else if (baselines.data.baselines.length === 0) {
    content = <p className="text-sm text-text-secondary">No baseline yet. Progress stays Unknown until v1 exists.</p>;
  } else {
    content = (
      <ol aria-label="Baseline versions" className="flex flex-col divide-y divide-border rounded-lg border border-border bg-background">
        {baselines.data.baselines.map((baseline, index) => (
          <BaselineEntry key={baseline.id} baseline={baseline} current={index === 0} />
        ))}
      </ol>
    );
  }
  return (
    <section aria-labelledby={headingId} data-timeline-section="baselines" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
            Baseline history
          </h2>
          {baselines.data?.requiresOwnerApproval ? (
            <p data-slot="requires-owner-approval" className="text-sm text-text-secondary">
              Revisions need owner approval.
            </p>
          ) : null}
        </div>
        {action}
      </div>
      {content}
    </section>
  );
}
