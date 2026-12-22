import type { PeriodKpi, WeightedProgressView } from "@dotteam/shared/contracts/milestones";

// Display text of project progress (`ui.coordination-kit`, TASK-086, DEC-024,
// AC-15). A finite project shows weighted milestone progress of its current
// baseline `vN`; a missing baseline or a zero denominator is `Unknown`, never
// `0%`. A retainer never shows a percentage: it lists period KPIs, and a
// missing actual reads `Unknown`, never `0`.

export const UNKNOWN_VALUE = "Unknown";

export const PROGRESS_UNKNOWN_REASONS: Readonly<Record<Extract<WeightedProgressView, { kind: "unknown" }>["reason"], string>> = {
  no_baseline: "No baseline yet.",
  zero_denominator: "No weighted milestone to measure.",
};

export const NO_PERIOD_KPIS_REASON = "No period KPIs recorded yet.";

const kpiNumberFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });

/**
 * A known weighted percentage as whole percent, rounded down so `100%` means
 * every weight is verified; any verified weight below 1 % reads `<1%`.
 */
export function formatProgressPercent(percent: number): string {
  if (percent > 0 && percent < 1) return "<1%";
  return `${Math.floor(percent)}%`;
}

/** `v2`; `null` (no baseline yet) has no version label. */
export function baselineVersionLabel(version: number | null): string | null {
  return version === null ? null : `v${version}`;
}

/** A KPI target or actual with its unit; a missing actual is `Unknown`, never `0`. */
export function periodKpiValueText(value: PeriodKpi["actual"] | null, unit: string): string {
  if (value === null || value === UNKNOWN_VALUE) return UNKNOWN_VALUE;
  const number = kpiNumberFormat.format(value);
  return unit.trim() === "" ? number : `${number} ${unit}`;
}

/** List summary of a retainer: `3 period KPIs · 1 unknown actual`; `Unknown` without KPIs. */
export function retainerSummaryText(periodKpiCount: number, unknownActualCount: number): string {
  if (periodKpiCount === 0) return UNKNOWN_VALUE;
  const kpis = `${periodKpiCount} period KPI${periodKpiCount === 1 ? "" : "s"}`;
  return unknownActualCount === 0
    ? kpis
    : `${kpis} · ${unknownActualCount} unknown actual${unknownActualCount === 1 ? "" : "s"}`;
}
