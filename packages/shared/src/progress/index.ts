import { isNonEmptyReason, ok, validationFailed, type DomainResult } from "../result/index";

// Verified weighted milestone progress (docs/spec/02 §Execution and state,
// DEC-024): progress = 100 × Σ(weight × verified_fraction) / Σ(weight).
// Finite projects report `weighted_milestone_pct`; retainers hide the
// 0–100 % bar and report `period_kpi_summary` instead.

export type ReportingMode = "finite" | "retainer";

export type MilestoneVerificationState = "unverified" | "verified";

export interface BaselineMilestone {
  readonly id: string;
  readonly name: string;
  /** Positive integer weight. */
  readonly weight: number;
  /** Agreed measurable completion, bounded 0..1; default binary from verification. */
  readonly verified_fraction: number;
}

export interface Baseline {
  readonly baseline_version: number;
  readonly milestones: readonly BaselineMilestone[];
  /** Approved scope-change reason; `null` only for the first baseline. */
  readonly revision_reason: string | null;
}

export type WeightedProgress =
  | {
      readonly kind: "known";
      readonly weighted_milestone_pct: number;
      readonly weighted_verified: number;
      readonly total_weight: number;
    }
  | { readonly kind: "unknown"; readonly reason: "zero_denominator" };

/** Default binary verification: an approved milestone counts 1, otherwise 0. */
export function binaryVerifiedFraction(state: MilestoneVerificationState): number {
  return state === "verified" ? 1 : 0;
}

function milestoneProblem(milestone: BaselineMilestone): string | null {
  if (!Number.isSafeInteger(milestone.weight) || milestone.weight <= 0) {
    return `Milestone ${milestone.id} weight must be a positive integer.`;
  }
  if (!(milestone.verified_fraction >= 0 && milestone.verified_fraction <= 1)) {
    return `Milestone ${milestone.id} verified_fraction must be between 0 and 1.`;
  }
  return null;
}

function assertMilestone(milestone: BaselineMilestone): void {
  const problem = milestoneProblem(milestone);
  if (problem !== null) throw new RangeError(problem);
}

/** Zero denominator is `unknown`, never `0` %. */
export function computeWeightedMilestonePct(milestones: readonly BaselineMilestone[]): WeightedProgress {
  let totalWeight = 0;
  let weightedVerified = 0;
  for (const milestone of milestones) {
    assertMilestone(milestone);
    totalWeight += milestone.weight;
    weightedVerified += milestone.weight * milestone.verified_fraction;
  }
  if (totalWeight === 0) {
    return { kind: "unknown", reason: "zero_denominator" };
  }
  return {
    kind: "known",
    weighted_milestone_pct: (100 * weightedVerified) / totalWeight,
    weighted_verified: weightedVerified,
    total_weight: totalWeight,
  };
}

export function createInitialBaseline(milestones: readonly BaselineMilestone[]): Baseline {
  milestones.forEach(assertMilestone);
  return Object.freeze({
    baseline_version: 1,
    milestones: Object.freeze([...milestones]),
    revision_reason: null,
  });
}

export interface BaselineRevision {
  readonly add_milestones: readonly BaselineMilestone[];
  /** Canceling or excluding a milestone changes the denominator only through a revision. */
  readonly exclude_milestone_ids: readonly string[];
  readonly reason: string;
}

/**
 * Creates the next baseline version from an approved revision. The previous
 * baseline is never mutated; callers keep it as immutable history.
 */
export function createBaselineRevision(previous: Baseline, revision: BaselineRevision): DomainResult<Baseline> {
  if (!isNonEmptyReason(revision.reason)) {
    return validationFailed("A baseline revision requires a non-empty reason.");
  }
  const existingIds = new Set(previous.milestones.map((m) => m.id));
  for (const id of revision.exclude_milestone_ids) {
    if (!existingIds.has(id)) {
      return validationFailed(`Cannot exclude unknown milestone ${id}.`);
    }
  }
  for (const milestone of revision.add_milestones) {
    if (existingIds.has(milestone.id)) {
      return validationFailed(`Milestone ${milestone.id} already exists in the baseline or this revision.`);
    }
    const problem = milestoneProblem(milestone);
    if (problem !== null) return validationFailed(problem);
    existingIds.add(milestone.id);
  }
  const excluded = new Set(revision.exclude_milestone_ids);
  const milestones = [
    ...previous.milestones.filter((m) => !excluded.has(m.id)),
    ...revision.add_milestones,
  ];
  return ok(
    Object.freeze({
      baseline_version: previous.baseline_version + 1,
      milestones: Object.freeze(milestones),
      revision_reason: revision.reason.trim(),
    }),
  );
}

export interface PeriodKpiInput {
  readonly period: string;
  readonly target: number;
  /** Approved actual; `null` when not yet verified. */
  readonly approved_actual: number | null;
  readonly unit: string;
  readonly measurement_source: string;
}

export interface PeriodKpiSummaryRow {
  readonly period: string;
  readonly target: number;
  /** Missing actuals are `"Unknown"`, never `0`. */
  readonly actual: number | "Unknown";
  readonly unit: string;
  readonly measurement_source: string;
}

export function buildPeriodKpiSummary(kpis: readonly PeriodKpiInput[]): readonly PeriodKpiSummaryRow[] {
  return kpis.map((kpi) => ({
    period: kpi.period,
    target: kpi.target,
    actual: kpi.approved_actual === null ? "Unknown" : kpi.approved_actual,
    unit: kpi.unit,
    measurement_source: kpi.measurement_source,
  }));
}

export type ProjectProgressReport =
  | {
      readonly reporting_mode: "finite";
      readonly show_lifecycle_progress_bar: true;
      readonly baseline_version: number;
      readonly progress: WeightedProgress;
    }
  | {
      readonly reporting_mode: "retainer";
      readonly show_lifecycle_progress_bar: false;
      readonly period_kpi_summary: readonly PeriodKpiSummaryRow[];
    };

export type ProjectProgressInput =
  | { readonly reporting_mode: "finite"; readonly baseline: Baseline }
  | { readonly reporting_mode: "retainer"; readonly period_kpis: readonly PeriodKpiInput[] };

export function buildProjectProgressReport(input: ProjectProgressInput): ProjectProgressReport {
  if (input.reporting_mode === "retainer") {
    return {
      reporting_mode: "retainer",
      show_lifecycle_progress_bar: false,
      period_kpi_summary: buildPeriodKpiSummary(input.period_kpis),
    };
  }
  return {
    reporting_mode: "finite",
    show_lifecycle_progress_bar: true,
    baseline_version: input.baseline.baseline_version,
    progress: computeWeightedMilestonePct(input.baseline.milestones),
  };
}
