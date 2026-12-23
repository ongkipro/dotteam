import type { PeriodKpi, ProjectProgress } from "@dotteam/shared/contracts/milestones";
import type { ProjectProgressSummary } from "@dotteam/shared/contracts/projects";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatCalendarDate } from "../../app/lib/format";
import {
  baselineVersionLabel,
  formatProgressPercent,
  NO_PERIOD_KPIS_REASON,
  periodKpiValueText,
  PROGRESS_UNKNOWN_REASONS,
  retainerSummaryText,
  UNKNOWN_VALUE,
} from "./logic/progress";

// Project progress (`ui.coordination-kit`, TASK-086, DEC-024, AC-15). Finite:
// a weighted milestone bar with its percentage and current baseline `vN`, or
// `Unknown` with the reason (no baseline, zero denominator) and no bar.
// Retainer: never a percentage or bar; the milestone read lists period KPIs
// (`Unknown` for a missing actual), the project list summary counts them.
// The period KPIs are a table from 768 px and a stacked list below it; the
// inactive variant is `display: none`, so it is out of the accessibility tree.

export function ProjectProgressDisplay({
  progress,
  className,
}: {
  /** `GET .../milestones` progress, or the project list/detail summary. */
  progress: ProjectProgress | ProjectProgressSummary;
  className?: string;
}) {
  if (progress.reportingMode === "finite") {
    return <FiniteProgress progress={progress} className={className} />;
  }
  return (
    <div
      data-slot="project-progress"
      data-reporting-mode="retainer"
      className={cn("flex min-w-0 flex-col gap-2 text-sm", className)}
    >
      <span className="font-medium text-foreground">Period KPIs</span>
      {"periodKpis" in progress ? (
        <PeriodKpiTable kpis={progress.periodKpis} />
      ) : (
        <RetainerSummary periodKpiCount={progress.periodKpiCount} unknownActualCount={progress.unknownActualCount} />
      )}
    </div>
  );
}

function FiniteProgress({
  progress,
  className,
}: {
  progress: Extract<ProjectProgress | ProjectProgressSummary, { reportingMode: "finite" }>;
  className?: string;
}) {
  const version = baselineVersionLabel(progress.baselineVersion);
  const weighted = progress.progress;
  return (
    <div
      data-slot="project-progress"
      data-reporting-mode="finite"
      data-progress={weighted.kind}
      className={cn("flex min-w-0 flex-col gap-1.5 text-sm", className)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="font-medium text-foreground">Milestone progress</span>
        <span className="inline-flex items-baseline gap-2">
          <span data-slot="progress-value" className="font-medium text-foreground tabular-nums">
            {weighted.kind === "known" ? formatProgressPercent(weighted.percent) : UNKNOWN_VALUE}
          </span>
          {version === null ? null : (
            <span data-slot="baseline-version" className="text-text-muted tabular-nums">
              Baseline {version}
            </span>
          )}
        </span>
      </div>
      {weighted.kind === "known" ? (
        <div
          role="progressbar"
          aria-label="Weighted milestone progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(weighted.percent)}
          aria-valuetext={formatProgressPercent(weighted.percent)}
          className="h-2 w-full overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full rounded-full bg-brand" style={{ width: `${weighted.percent}%` }} />
        </div>
      ) : (
        <span data-slot="progress-unknown-reason" className="text-text-secondary">
          {PROGRESS_UNKNOWN_REASONS[weighted.reason]}
        </span>
      )}
    </div>
  );
}

function RetainerSummary({ periodKpiCount, unknownActualCount }: { periodKpiCount: number; unknownActualCount: number }) {
  return (
    <span className="inline-flex flex-col gap-0.5">
      <span data-slot="progress-value" className="text-foreground tabular-nums">
        {retainerSummaryText(periodKpiCount, unknownActualCount)}
      </span>
      {periodKpiCount === 0 ? <span className="text-text-secondary">{NO_PERIOD_KPIS_REASON}</span> : null}
    </span>
  );
}

function PeriodKpiTable({ kpis }: { kpis: readonly PeriodKpi[] }) {
  if (kpis.length === 0) {
    return <RetainerSummary periodKpiCount={0} unknownActualCount={0} />;
  }
  return (
    <>
      <div data-slot="period-kpi-table" className="hidden md:block">
        <Table aria-label="Period KPIs">
          <TableHeader>
            <TableRow>
              <TableHead>KPI</TableHead>
              <TableHead>Period</TableHead>
              <TableHead className="text-end">Target</TableHead>
              <TableHead className="text-end">Actual</TableHead>
              <TableHead>Source</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {kpis.map((kpi) => (
              <TableRow key={kpi.id} data-kpi-id={kpi.id}>
                <TableCell className="font-medium text-foreground">{kpi.name}</TableCell>
                <TableCell className="tabular-nums">{periodText(kpi)}</TableCell>
                <TableCell className="text-end tabular-nums">{periodKpiValueText(kpi.target, kpi.unit)}</TableCell>
                <TableCell
                  data-actual={kpi.actual === UNKNOWN_VALUE ? "unknown" : "known"}
                  className={cn("text-end tabular-nums", kpi.actual === UNKNOWN_VALUE && "text-text-muted")}
                >
                  {periodKpiValueText(kpi.actual, kpi.unit)}
                </TableCell>
                <TableCell className="text-text-secondary">{sourceText(kpi)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul aria-label="Period KPIs" data-slot="period-kpi-list" className="flex flex-col divide-y divide-border md:hidden">
        {kpis.map((kpi) => (
          <li key={kpi.id} data-kpi-item={kpi.id} className="flex min-w-0 flex-col gap-1 py-2 first:pt-0 last:pb-0">
            <span className="font-medium break-words text-foreground [overflow-wrap:anywhere]">{kpi.name}</span>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
              <dt className="text-text-secondary">Period</dt>
              <dd className="tabular-nums [overflow-wrap:anywhere]">{periodText(kpi)}</dd>
              <dt className="text-text-secondary">Target</dt>
              <dd className="tabular-nums [overflow-wrap:anywhere]">{periodKpiValueText(kpi.target, kpi.unit)}</dd>
              <dt className="text-text-secondary">Actual</dt>
              <dd
                data-actual={kpi.actual === UNKNOWN_VALUE ? "unknown" : "known"}
                className={cn("tabular-nums [overflow-wrap:anywhere]", kpi.actual === UNKNOWN_VALUE && "text-text-muted")}
              >
                {periodKpiValueText(kpi.actual, kpi.unit)}
              </dd>
              <dt className="text-text-secondary">Source</dt>
              <dd className="text-text-secondary [overflow-wrap:anywhere]">{sourceText(kpi)}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function periodText(kpi: PeriodKpi): string {
  return `${formatCalendarDate(kpi.periodStart)} – ${formatCalendarDate(kpi.periodEnd)}`;
}

function sourceText(kpi: PeriodKpi): string {
  return kpi.measurementSource.trim() === "" ? "Not set" : kpi.measurementSource;
}
