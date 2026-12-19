import {
  computeProjectHealth,
  recordHealthOverride,
  resolveEffectiveHealth,
  type Blocker,
  type HealthMilestone,
  type HealthOverride,
  type ProjectHealthInput,
} from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import { fixtureActors } from "../../helpers/domain-fixture";

const { owner, director, cto, teamAMember } = fixtureActors;

// 2026-12-19 10:00 WIB.
const NOW = "2026-12-19T03:00:00Z";

const milestone = (target_date: string, overrides: Partial<HealthMilestone> = {}): HealthMilestone => ({
  id: "ms_1",
  name: "Launch",
  state: "active",
  target_date,
  ...overrides,
});

const blocker = (opened_at: string, overrides: Partial<Blocker> = {}): Blocker => ({
  id: "blk_1",
  required: true,
  critical: false,
  opened_at,
  resolved_at: null,
  ...overrides,
});

const input = (overrides: Partial<ProjectHealthInput> = {}): ProjectHealthInput => ({
  now: NOW,
  milestones: [],
  tasks: [],
  blockers: [],
  update_cadence: null,
  ...overrides,
});

describe("domain.health deterministic WIB base health (DEC-022)", () => {
  it("On track with zero overdue milestones and no stale required blocker, with a reason", () => {
    const result = computeProjectHealth(input({ milestones: [milestone("2026-12-31")] }));
    expect(result.health).toBe("on_track");
    expect(result.reason.length).toBeGreaterThan(0);
  });

  it("Off track when an active milestone is >= 1 WIB calendar day past target", () => {
    expect(computeProjectHealth(input({ milestones: [milestone("2026-12-18")] }))).toEqual({
      health: "off_track",
      reason: 'Milestone "Launch" is 1 day past its target date 2026-12-18 (WIB).',
    });
    // Verified or excluded milestones never count.
    expect(computeProjectHealth(input({ milestones: [milestone("2026-12-01", { state: "verified" })] })).health).toBe("on_track");
    expect(computeProjectHealth(input({ milestones: [milestone("2026-12-01", { state: "excluded" })] })).health).toBe("on_track");
  });

  it("uses the WIB day boundary, not UTC", () => {
    const target = [milestone("2026-12-18")];
    // 23:59:59 WIB on 2026-12-18: not yet overdue.
    expect(computeProjectHealth(input({ now: "2026-12-18T16:59:59Z", milestones: target })).health).not.toBe("off_track");
    // 00:00 WIB on 2026-12-19 while UTC is still 2026-12-18: overdue.
    expect(computeProjectHealth(input({ now: "2026-12-18T17:00:00Z", milestones: target })).health).toBe("off_track");
  });

  it("At risk when a required blocker is open more than 48 hours", () => {
    expect(computeProjectHealth(input({ blockers: [blocker("2026-12-17T03:00:00Z")] })).health).toBe("on_track");
    expect(computeProjectHealth(input({ blockers: [blocker("2026-12-17T02:59:59Z")] }))).toMatchObject({
      health: "at_risk",
      reason: "Required blocker open more than 48 hours (since 2026-12-17T02:59:59Z).",
    });
    // Non-required or resolved blockers do not count.
    expect(computeProjectHealth(input({ blockers: [blocker("2026-12-10T00:00:00Z", { required: false })] })).health).toBe("on_track");
    expect(
      computeProjectHealth(input({ blockers: [blocker("2026-12-10T00:00:00Z", { resolved_at: "2026-12-11T00:00:00Z" })] })).health,
    ).toBe("on_track");
  });

  it("Off track when a critical blocker is open more than 120 hours", () => {
    expect(computeProjectHealth(input({ blockers: [blocker("2026-12-14T03:00:00Z", { critical: true })] })).health).toBe("at_risk");
    expect(computeProjectHealth(input({ blockers: [blocker("2026-12-14T02:59:59Z", { critical: true })] }))).toMatchObject({
      health: "off_track",
      reason: "Critical blocker open more than 120 hours (since 2026-12-14T02:59:59Z).",
    });
  });

  it("At risk when an active milestone is due within <= 2 WIB days with required work not In review or Done", () => {
    const tasks = [{ milestone_id: "ms_1", required: true, status: "in_progress" as const }];
    expect(computeProjectHealth(input({ milestones: [milestone("2026-12-21")], tasks }))).toEqual({
      health: "at_risk",
      reason: 'Milestone "Launch" is due in 2 days with 1 required task not yet In review or Done.',
    });
    expect(computeProjectHealth(input({ milestones: [milestone("2026-12-19")], tasks })).health).toBe("at_risk");
    expect(computeProjectHealth(input({ milestones: [milestone("2026-12-22")], tasks })).health).toBe("on_track");
    const reviewed = [
      { milestone_id: "ms_1", required: true, status: "in_review" as const },
      { milestone_id: "ms_1", required: true, status: "done" as const },
      { milestone_id: "ms_1", required: false, status: "backlog" as const },
      { milestone_id: "ms_1", required: true, status: "canceled" as const },
    ];
    expect(computeProjectHealth(input({ milestones: [milestone("2026-12-21")], tasks: reviewed })).health).toBe("on_track");
  });

  it("At risk when the expected update cadence is overdue", () => {
    const cadence = (last_update_at: string) => ({ cadence_days: 7, last_update_at });
    expect(computeProjectHealth(input({ update_cadence: cadence("2026-12-12T03:00:00Z") })).health).toBe("on_track");
    expect(computeProjectHealth(input({ update_cadence: cadence("2026-12-11T03:00:00Z") }))).toMatchObject({ health: "at_risk" });
  });

  it("Off track outranks At risk", () => {
    const result = computeProjectHealth(
      input({ milestones: [milestone("2026-12-17")], blockers: [blocker("2026-12-10T00:00:00Z")] }),
    );
    expect(result.health).toBe("off_track");
  });

  it("is independent of completion: a fully complete-looking project can still be Off track", () => {
    const tasks = [{ milestone_id: "ms_1", required: true, status: "done" as const }];
    expect(computeProjectHealth(input({ milestones: [milestone("2026-12-01")], tasks })).health).toBe("off_track");
  });
});

describe("domain.health 7-day manual override (DEC-022)", () => {
  const computed = { health: "at_risk" as const, reason: "Required blocker open more than 48 hours (since 2026-12-17T01:00:00Z)." };

  it("Staff cannot override (403 FORBIDDEN)", () => {
    expect(recordHealthOverride(teamAMember, { health: "on_track", reason: "Looks fine", now: NOW })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });

  it("Director, CTO and owner need a non-empty audited reason", () => {
    for (const actor of [director, cto, owner]) {
      expect(recordHealthOverride(actor, { health: "on_track", reason: "   ", now: NOW })).toMatchObject({
        ok: false,
        error: { code: "VALIDATION_FAILED" },
      });
      expect(recordHealthOverride(actor, { health: "on_track", reason: "Blocker is a vendor holiday", now: NOW })).toMatchObject({
        ok: true,
        value: { expires_at: "2026-12-26T03:00:00Z", actor_role: actor.role },
      });
    }
  });

  it("shows computed base health with attribution and expires after 7 days", () => {
    const result = recordHealthOverride(cto, { health: "on_track", reason: "Vendor confirmed fix date", now: NOW });
    if (!result.ok) throw new Error("override should be recorded");
    const override: HealthOverride = result.value;

    const active = resolveEffectiveHealth(computed, override, "2026-12-26T02:59:59Z");
    expect(active.health).toBe("on_track");
    expect(active.computed).toEqual(computed);
    expect(active.label).toContain("Manual override by CTO (computed: At risk)");

    const expired = resolveEffectiveHealth(computed, override, "2026-12-26T03:00:00Z");
    expect(expired).toMatchObject({ health: "at_risk", override: null, label: "At risk" });
  });

  it("renewal is a fresh audited override with a new 7-day window", () => {
    const renewed = recordHealthOverride(director, { health: "on_track", reason: "Renewed after review", now: "2026-12-25T03:00:00Z" });
    expect(renewed).toMatchObject({ ok: true, value: { expires_at: "2027-01-01T03:00:00Z" } });
  });
});
