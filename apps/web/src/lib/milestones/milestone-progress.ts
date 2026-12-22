import {
  binaryVerifiedFraction,
  buildProjectProgressReport,
  computeWeightedMilestonePct,
  type WeightedProgress,
} from "@dotteam/shared";
import type {
  MilestoneStatus,
  NextMilestone,
  PeriodKpi,
  ProjectProgress,
  WeightedProgressView,
} from "@dotteam/shared/contracts/milestones";

// Deterministic weighted milestone progress (DEC-024, `B03-L2-05`, AC-05,
// AC-15): `buildProjectProgressReport` over the current baseline version, its
// stored weights and each milestone's binary verification. A missing
// baseline or a zero denominator is `unknown`, never `0` %; a retainer never
// reports a `0–100 %` bar, only period KPIs with `"Unknown"` actuals.

/** A milestone of one baseline version with the weight stored for that version. */
export interface BaselineMilestoneRow {
  id: string;
  name: string;
  weight: number;
  status: MilestoneStatus;
  targetDate: string;
}

export interface PeriodKpiRow {
  id: string;
  name: string;
  periodStart: string;
  periodEnd: string;
  targetValue: number;
  actualValue: number | null;
  unit: string;
  measurementSource: string;
  version: number;
}

export function toWeightedProgressView(progress: WeightedProgress): WeightedProgressView {
  if (progress.kind === "unknown") {
    return { kind: "unknown", reason: progress.reason };
  }
  return {
    kind: "known",
    percent: progress.weighted_milestone_pct,
    weightedVerified: progress.weighted_verified,
    totalWeight: progress.total_weight,
  };
}

/** Progress of one baseline version's milestones with today's verification. */
export function baselineProgress(milestones: readonly BaselineMilestoneRow[]): WeightedProgressView {
  return toWeightedProgressView(
    computeWeightedMilestonePct(
      milestones.map((milestone) => ({
        id: milestone.id,
        name: milestone.name,
        weight: milestone.weight,
        verified_fraction: binaryVerifiedFraction(milestone.status === "verified" ? "verified" : "unverified"),
      })),
    ),
  );
}

export function toPeriodKpi(row: PeriodKpiRow): PeriodKpi {
  return {
    id: row.id,
    name: row.name,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    target: row.targetValue,
    actual: row.actualValue ?? "Unknown",
    unit: row.unit,
    measurementSource: row.measurementSource,
    version: row.version,
  };
}

/**
 * `buildProjectProgressReport` for a finite project's current baseline
 * (`null` before `v1`) or a retainer's period KPIs.
 */
export function projectProgressReport(
  input:
    | { reportingMode: "finite"; baselineVersion: number | null; milestones: readonly BaselineMilestoneRow[] }
    | { reportingMode: "retainer"; periodKpis: readonly PeriodKpiRow[] },
): ProjectProgress {
  if (input.reportingMode === "retainer") {
    const report = buildProjectProgressReport({
      reporting_mode: "retainer",
      period_kpis: input.periodKpis.map((kpi) => ({
        period: kpi.id,
        target: kpi.targetValue,
        approved_actual: kpi.actualValue,
        unit: kpi.unit,
        measurement_source: kpi.measurementSource,
      })),
    });
    if (report.reporting_mode !== "retainer") {
      throw new Error("retainer progress report expected");
    }
    return {
      reportingMode: "retainer",
      showProgressBar: report.show_lifecycle_progress_bar,
      periodKpis: input.periodKpis.map(toPeriodKpi),
    };
  }
  if (input.baselineVersion === null) {
    return {
      reportingMode: "finite",
      showProgressBar: true,
      baselineVersion: null,
      progress: { kind: "unknown", reason: "no_baseline" },
    };
  }
  const report = buildProjectProgressReport({
    reporting_mode: "finite",
    baseline: {
      baseline_version: input.baselineVersion,
      revision_reason: null,
      milestones: input.milestones.map((milestone) => ({
        id: milestone.id,
        name: milestone.name,
        weight: milestone.weight,
        verified_fraction: binaryVerifiedFraction(milestone.status === "verified" ? "verified" : "unverified"),
      })),
    },
  });
  if (report.reporting_mode !== "finite") {
    throw new Error("finite progress report expected");
  }
  return {
    reportingMode: "finite",
    showProgressBar: report.show_lifecycle_progress_bar,
    baselineVersion: report.baseline_version,
    progress: toWeightedProgressView(report.progress),
  };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The earliest `active` milestone of the current baseline by target date, then id. */
export function pickNextMilestone(milestones: readonly BaselineMilestoneRow[]): NextMilestone {
  const next = milestones
    .filter((milestone) => milestone.status === "active")
    .sort((left, right) => compareText(left.targetDate, right.targetDate) || compareText(left.id, right.id))[0];
  return next === undefined ? null : { id: next.id, name: next.name, targetDate: next.targetDate };
}
