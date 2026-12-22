import type { Milestone } from "@dotteam/shared/contracts/milestones";
import { PROJECT_SUMMARY_TIME_ZONE, type ProjectHealthView } from "@dotteam/shared/contracts/projects";
import { describe, expect, it } from "vitest";
import { allowedCommentAssignmentActions } from "../../src/components/coordination/logic/assigned-comment";
import { custodySide, custodyText, handoverStatusLabel } from "../../src/components/coordination/logic/handover";
import { CLOSED_HEALTH_LABEL, healthDisplay } from "../../src/components/coordination/logic/health";
import { milestoneStatusLabel, milestoneTaskSummary } from "../../src/components/coordination/logic/milestone";
import {
  baselineVersionLabel,
  formatProgressPercent,
  periodKpiValueText,
  retainerSummaryText,
} from "../../src/components/coordination/logic/progress";

// Display models of the coordination kit (`ui.coordination-kit`, TASK-086):
// override attribution with the computed base, honest `Unknown` progress,
// custody wording and assigned-comment actions taken only from the server's
// `allowedActions`.

const BASE = { computedAt: "2027-01-11T03:00:00Z", timeZone: PROJECT_SUMMARY_TIME_ZONE } as const;

const AT_RISK_COMPUTED = { health: "at_risk", label: "At risk", reason: "Milestone Design review is due in 1 day." } as const;

const CTO_OVERRIDE = {
  id: "override-1",
  health: "off_track",
  reason: "Client paused approvals.",
  actor: { id: "user-cto", name: "Citra CTO" },
  actorRole: "cto",
  recordedAt: "2027-01-11T03:00:00Z",
  expiresAt: "2027-01-18T03:00:00Z",
} as const;

describe("healthDisplay", () => {
  it("words a live computed health with its reason and no override", () => {
    const view: ProjectHealthView = {
      ...BASE,
      basis: "live",
      effective: "at_risk",
      label: "At risk",
      computed: AT_RISK_COMPUTED,
      override: null,
    };
    expect(healthDisplay(view)).toEqual({
      state: "at_risk",
      label: "At risk",
      reason: AT_RISK_COMPUTED.reason,
      override: null,
    });
  });

  it("attributes an override to its role and keeps the computed base and reason", () => {
    const view: ProjectHealthView = {
      ...BASE,
      basis: "live",
      effective: "off_track",
      label: "Off track · Manual override by CTO (computed: At risk)",
      computed: AT_RISK_COMPUTED,
      override: CTO_OVERRIDE,
    };
    expect(healthDisplay(view)).toEqual({
      state: "off_track",
      label: "Off track",
      reason: AT_RISK_COMPUTED.reason,
      override: {
        attribution: "Manual override by CTO (computed: At risk)",
        reason: "Client paused approvals.",
        expiresAt: "2027-01-18T03:00:00Z",
      },
    });
  });

  it("names the owner and Director roles with the shared role labels", () => {
    for (const [actorRole, roleLabel] of [
      ["owner", "owner"],
      ["director", "Director"],
    ] as const) {
      const view: ProjectHealthView = {
        ...BASE,
        basis: "unknown",
        effective: "on_track",
        label: `On track · Manual override by ${roleLabel} (computed: Unknown)`,
        computed: { health: "unknown", label: "Unknown", reason: "No milestone or open blocker to compute health from yet." },
        override: { ...CTO_OVERRIDE, health: "on_track", actorRole },
      };
      expect(healthDisplay(view).override?.attribution).toBe(`Manual override by ${roleLabel} (computed: Unknown)`);
    }
  });

  it("is Unknown with the missing basis, never On track", () => {
    const view: ProjectHealthView = {
      ...BASE,
      basis: "unknown",
      effective: "unknown",
      label: "Unknown",
      computed: { health: "unknown", label: "Unknown", reason: "No milestone or open blocker to compute health from yet." },
      override: null,
    };
    expect(healthDisplay(view)).toMatchObject({ state: "unknown", label: "Unknown" });
  });

  it("has no live health for a closed project", () => {
    const view: ProjectHealthView = { ...BASE, basis: "closed", effective: null, label: null, computed: null, override: null };
    expect(healthDisplay(view)).toMatchObject({ state: "closed", label: CLOSED_HEALTH_LABEL, override: null });
  });
});

describe("progress text", () => {
  it("rounds known progress down so 100% means fully verified", () => {
    expect(formatProgressPercent(50)).toBe("50%");
    expect(formatProgressPercent(99.9)).toBe("99%");
    expect(formatProgressPercent(100)).toBe("100%");
    expect(formatProgressPercent(0)).toBe("0%");
    expect(formatProgressPercent(0.4)).toBe("<1%");
  });

  it("labels the baseline version", () => {
    expect(baselineVersionLabel(2)).toBe("v2");
    expect(baselineVersionLabel(null)).toBeNull();
  });

  it("reads a missing KPI actual as Unknown, never 0", () => {
    expect(periodKpiValueText("Unknown", "leads")).toBe("Unknown");
    expect(periodKpiValueText(null, "leads")).toBe("Unknown");
    expect(periodKpiValueText(0, "leads")).toBe("0 leads");
    expect(periodKpiValueText(1250.5, "")).toBe("1,250.5");
  });

  it("summarizes retainer KPIs without a percentage, Unknown without KPIs", () => {
    expect(retainerSummaryText(0, 0)).toBe("Unknown");
    expect(retainerSummaryText(1, 0)).toBe("1 period KPI");
    expect(retainerSummaryText(3, 1)).toBe("3 period KPIs · 1 unknown actual");
    expect(retainerSummaryText(3, 2)).not.toContain("%");
  });
});

describe("handover text", () => {
  const delivery = { id: "team-delivery", name: "Delivery" };
  const design = { id: "team-design", name: "Design" };

  it("keeps custody with the sending team until Acknowledge", () => {
    const handover = { sendingTeam: delivery, receivingTeam: design, custodyTeam: delivery };
    expect(custodySide(handover)).toBe("sending");
    expect(custodyText(handover)).toBe("Custody: Delivery (sending team)");
  });

  it("names the receiving team once it holds custody", () => {
    const handover = { sendingTeam: delivery, receivingTeam: design, custodyTeam: design };
    expect(custodySide(handover)).toBe("receiving");
    expect(custodyText(handover)).toBe("Custody: Design (receiving team)");
  });

  it("labels every status in words", () => {
    expect(handoverStatusLabel("changes_requested")).toBe("Changes requested");
    expect(handoverStatusLabel("acknowledged")).toBe("Acknowledged");
  });
});

describe("milestone text", () => {
  const task = (taskId: string, status: string, required: boolean): Milestone["tasks"][number] => ({
    taskId,
    title: `Task ${taskId}`,
    status,
    required,
  });

  it("counts done required tasks", () => {
    expect(milestoneTaskSummary([task("a", "done", true), task("b", "in_progress", true), task("c", "done", false)])).toBe(
      "1 of 2 required tasks done",
    );
    expect(milestoneTaskSummary([task("a", "done", true)])).toBe("1 of 1 required task done");
    expect(milestoneTaskSummary([task("a", "ready", false)])).toBe("1 linked task (optional)");
    expect(milestoneTaskSummary([])).toBe("No linked tasks");
    expect(milestoneStatusLabel("verified")).toBe("Verified");
  });
});

describe("allowedCommentAssignmentActions", () => {
  it("offers exactly the actions the server allows, in a fixed order", () => {
    expect(allowedCommentAssignmentActions({ assign: false, acknowledge: false, resolve: false, reopen: false })).toEqual([]);
    expect(allowedCommentAssignmentActions({ assign: true, acknowledge: false, resolve: false, reopen: false })).toEqual(["assign"]);
    expect(allowedCommentAssignmentActions({ assign: false, acknowledge: true, resolve: true, reopen: false })).toEqual([
      "acknowledge",
      "resolve",
    ]);
    expect(allowedCommentAssignmentActions({ assign: false, acknowledge: false, resolve: false, reopen: true })).toEqual(["reopen"]);
  });
});
