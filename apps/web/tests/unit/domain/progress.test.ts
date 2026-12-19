import {
  binaryVerifiedFraction,
  buildProjectProgressReport,
  computeWeightedMilestonePct,
  createBaselineRevision,
  createInitialBaseline,
  freezePublishedProgress,
  type Baseline,
} from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import {
  fixtureBaselineV1Milestones,
  fixtureV2AddedMilestone,
  fixtureV2Reason,
} from "../../helpers/domain-fixture";

function v2From(v1: Baseline): Baseline {
  const revised = createBaselineRevision(v1, {
    add_milestones: [fixtureV2AddedMilestone],
    exclude_milestone_ids: [],
    reason: fixtureV2Reason,
  });
  if (!revised.ok) throw new Error(revised.error.message);
  return revised.value;
}

describe("domain.progress weighted milestones (spec 12 fixture)", () => {
  it("baseline v1 weights 20/30/50 with the first two verified gives 50%", () => {
    const v1 = createInitialBaseline(fixtureBaselineV1Milestones);
    expect(v1.baseline_version).toBe(1);
    expect(v1.milestones.map((m) => m.weight)).toEqual([20, 30, 50]);
    expect(computeWeightedMilestonePct(v1.milestones)).toEqual({
      kind: "known",
      weighted_milestone_pct: 50,
      weighted_verified: 50,
      total_weight: 100,
    });
  });

  it("approved fourth milestone of weight 25 creates v2 at 40% with the reason kept", () => {
    const v1 = createInitialBaseline(fixtureBaselineV1Milestones);
    const v2 = v2From(v1);
    expect(v2.baseline_version).toBe(2);
    expect(v2.revision_reason).toBe(fixtureV2Reason);
    expect(computeWeightedMilestonePct(v2.milestones)).toMatchObject({
      kind: "known",
      weighted_milestone_pct: 40,
      total_weight: 125,
    });
    // v1 stays immutable history.
    expect(v1.milestones).toHaveLength(3);
    expect(Object.isFrozen(v1)).toBe(true);
    expect(computeWeightedMilestonePct(v1.milestones)).toMatchObject({ weighted_milestone_pct: 50 });
  });

  it("a snapshot published under v1 stays 50% after v2 is approved", () => {
    const v1 = createInitialBaseline(fixtureBaselineV1Milestones);
    const published = freezePublishedProgress(
      1,
      "2026-12-01T03:00:00Z",
      buildProjectProgressReport({ reporting_mode: "finite", baseline: v1 }),
    );
    const v2 = v2From(v1);
    const current = buildProjectProgressReport({ reporting_mode: "finite", baseline: v2 });
    expect(current).toMatchObject({ baseline_version: 2, progress: { weighted_milestone_pct: 40 } });
    expect(published.baseline_version).toBe(1);
    expect(published.progress).toMatchObject({ baseline_version: 1, progress: { weighted_milestone_pct: 50 } });
    expect(Object.isFrozen(published.progress)).toBe(true);
  });

  it("zero denominator is Unknown, not zero", () => {
    expect(computeWeightedMilestonePct([])).toEqual({ kind: "unknown", reason: "zero_denominator" });
  });

  it("a known 0% differs from Unknown", () => {
    const progress = computeWeightedMilestonePct([{ id: "m", name: "M", weight: 10, verified_fraction: 0 }]);
    expect(progress).toMatchObject({ kind: "known", weighted_milestone_pct: 0 });
  });

  it("excluding a milestone changes the denominator only through an approved revision", () => {
    const v1 = createInitialBaseline(fixtureBaselineV1Milestones);
    const revised = createBaselineRevision(v1, {
      add_milestones: [],
      exclude_milestone_ids: ["ms_launch"],
      reason: "Launch canceled by approved scope change.",
    });
    expect(revised.ok && computeWeightedMilestonePct(revised.value.milestones)).toMatchObject({
      weighted_milestone_pct: 100,
      total_weight: 50,
    });
  });

  it("rejects a revision without a reason or with unknown/duplicate milestones", () => {
    const v1 = createInitialBaseline(fixtureBaselineV1Milestones);
    expect(createBaselineRevision(v1, { add_milestones: [], exclude_milestone_ids: [], reason: "  " })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(
      createBaselineRevision(v1, { add_milestones: [], exclude_milestone_ids: ["ms_missing"], reason: "x" }),
    ).toMatchObject({ ok: false });
    expect(
      createBaselineRevision(v1, { add_milestones: [fixtureBaselineV1Milestones[0]!], exclude_milestone_ids: [], reason: "x" }),
    ).toMatchObject({ ok: false });
  });

  it("rejects duplicate ids inside add_milestones and invalid added milestones without throwing (review R3 finding 3)", () => {
    const v1 = createInitialBaseline(fixtureBaselineV1Milestones);
    const added = { id: "ms_new", name: "New", weight: 10, verified_fraction: 0 };
    expect(
      createBaselineRevision(v1, { add_milestones: [added, { ...added, name: "New copy" }], exclude_milestone_ids: [], reason: "x" }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    for (const invalid of [
      { ...added, weight: 0 },
      { ...added, weight: 1.5 },
      { ...added, verified_fraction: 1.2 },
      { ...added, verified_fraction: Number.NaN },
    ]) {
      let result: ReturnType<typeof createBaselineRevision> | undefined;
      expect(() => {
        result = createBaselineRevision(v1, { add_milestones: [invalid], exclude_milestone_ids: [], reason: "x" });
      }).not.toThrow();
      expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
    // The previous baseline is untouched by rejected revisions.
    expect(v1.milestones).toHaveLength(fixtureBaselineV1Milestones.length);
  });

  it("requires positive integer weights and fractions bounded 0..1", () => {
    expect(() => computeWeightedMilestonePct([{ id: "m", name: "M", weight: 0, verified_fraction: 0 }])).toThrow(RangeError);
    expect(() => computeWeightedMilestonePct([{ id: "m", name: "M", weight: 1.5, verified_fraction: 0 }])).toThrow(RangeError);
    expect(() => computeWeightedMilestonePct([{ id: "m", name: "M", weight: 1, verified_fraction: 1.2 }])).toThrow(RangeError);
    expect(() => computeWeightedMilestonePct([{ id: "m", name: "M", weight: 1, verified_fraction: Number.NaN }])).toThrow(RangeError);
  });

  it("defaults to binary verification", () => {
    expect(binaryVerifiedFraction("verified")).toBe(1);
    expect(binaryVerifiedFraction("unverified")).toBe(0);
  });
});

describe("domain.progress retainer reporting (DEC-024)", () => {
  it("hides the lifecycle bar and labels missing actuals Unknown, never 0", () => {
    const report = buildProjectProgressReport({
      reporting_mode: "retainer",
      period_kpis: [
        { period: "2026-11", target: 12, approved_actual: 0, unit: "articles", measurement_source: "CMS export" },
        { period: "2026-12", target: 12, approved_actual: null, unit: "articles", measurement_source: "CMS export" },
      ],
    });
    expect(report.reporting_mode).toBe("retainer");
    expect(report.show_lifecycle_progress_bar).toBe(false);
    expect(report).not.toHaveProperty("progress");
    expect(report.reporting_mode === "retainer" && report.period_kpi_summary.map((r) => r.actual)).toEqual([0, "Unknown"]);
  });
});
