import type { CommentAssignment, CommentAssignmentAllowedActions } from "@dotteam/shared/contracts/comments";
import type { Milestone, PeriodKpi, ProjectProgress } from "@dotteam/shared/contracts/milestones";
import {
  PROJECT_SUMMARY_TIME_ZONE,
  type ProjectHealthView,
  type ProjectProgressSummary,
} from "@dotteam/shared/contracts/projects";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Rendered markup of the coordination kit (`ui.coordination-kit`, TASK-086):
// text + dot health with override attribution, computed base and WIB expiry;
// finite/retainer/unknown progress without `0%` or a retainer `%` bar;
// custody wording; `AssignedCommentBar` actions only from `allowedActions`;
// the `Capacity: Unknown` non-performance workload copy.
//
// The Node unit project has neither the Vite `@/` aliases nor a `jsx`
// tsconfig setting. The mocks below forward each alias the kit imports to the
// real module, and the `.tsx` kit is loaded through a non-literal `import()`
// so `tsc -p tsconfig.node.json` does not compile its JSX (the app tsconfig
// type-checks it).

vi.mock("@/lib/utils", () => vi.importActual("../../src/app/lib/utils"));
vi.mock("@/components/ui/button", () => vi.importActual("../../src/components/ui/button"));
vi.mock("@/components/ui/table", () => vi.importActual("../../src/components/ui/table"));

type Component<Props> = (props: Props) => ReactNode;

interface AssignedThread {
  id: string;
  assignment: CommentAssignment | null;
  allowedActions: CommentAssignmentAllowedActions;
}

type AssignmentAction = "assign" | "acknowledge" | "resolve" | "reopen";

interface AssignedCommentBarProps {
  thread: AssignedThread;
  onAction: (action: AssignmentAction, thread: AssignedThread) => void;
  pendingAction?: AssignmentAction | null;
}

const KIT_DIR: string = "../../src/components/coordination/";

async function kitModule<Module>(file: string): Promise<Module> {
  return (await import(`${KIT_DIR}${file}`)) as Module;
}

const { ProjectHealthBadge } = await kitModule<{ ProjectHealthBadge: Component<{ health: ProjectHealthView }> }>(
  "project-health-badge",
);
const { ProjectProgressDisplay } = await kitModule<{
  ProjectProgressDisplay: Component<{ progress: ProjectProgress | ProjectProgressSummary }>;
}>("project-progress-display");
const { HandoverStatusBadge, CustodyBadge } = await kitModule<{
  HandoverStatusBadge: Component<{ status: string }>;
  CustodyBadge: Component<{ handover: Record<"sendingTeam" | "receivingTeam" | "custodyTeam", { id: string; name: string }> }>;
}>("handover-badges");
const { MilestoneRow } = await kitModule<{ MilestoneRow: Component<{ milestone: Milestone; actions?: ReactNode }> }>(
  "milestone-row",
);
const { AssignedCommentBar } = await kitModule<{ AssignedCommentBar: Component<AssignedCommentBarProps> }>(
  "assigned-comment-bar",
);
const { HandoverEscalationBadge } = await kitModule<{
  HandoverEscalationBadge: Component<{ escalatedAt: string; timeVisible?: boolean }>;
}>("handover-escalation-badge");
const { WorkloadDisclaimer } = await kitModule<{ WorkloadDisclaimer: Component<Record<string, never>> }>(
  "workload-disclaimer",
);

function render<Props extends object>(component: Component<Props>, props: Props): string {
  return renderToStaticMarkup(createElement(component, props));
}

/** Visible text of markup (tags removed, entities kept). */
function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

const BASE = { computedAt: "2027-01-11T03:00:00Z", timeZone: PROJECT_SUMMARY_TIME_ZONE } as const;
const AT_RISK = { health: "at_risk", label: "At risk", reason: "Milestone Design review is due in 1 day." } as const;

describe("ProjectHealthBadge", () => {
  it("shows a dot with the health in words and its reason", () => {
    const html = render(ProjectHealthBadge, {
      health: { ...BASE, basis: "live", effective: "at_risk", label: "At risk", computed: AT_RISK, override: null },
    });
    expect(html).toContain('data-health="at_risk"');
    expect(html).toContain('data-slot="status-dot" data-tone="warning"');
    expect(html).toContain('aria-hidden="true"');
    expect(text(html)).toBe("At risk Milestone Design review is due in 1 day.");
    expect(html).not.toContain("data-override");
  });

  it("attributes an override and keeps the computed base, reason and WIB expiry visible", () => {
    const html = render(ProjectHealthBadge, {
      health: {
        ...BASE,
        basis: "live",
        effective: "off_track",
        label: "Off track · Manual override by CTO (computed: At risk)",
        computed: AT_RISK,
        override: {
          id: "override-1",
          health: "off_track",
          reason: "Client paused approvals.",
          actor: { id: "user-cto", name: "Citra CTO" },
          actorRole: "cto",
          recordedAt: "2027-01-11T03:00:00Z",
          expiresAt: "2027-01-18T03:00:00Z",
        },
      },
    });
    expect(html).toContain('data-health="off_track" data-override=""');
    expect(html).toContain('data-tone="danger"');
    const visible = text(html);
    expect(visible).toContain("Off track");
    expect(visible).toContain("Manual override by CTO (computed: At risk)");
    expect(visible).toContain("Override reason: Client paused approvals.");
    expect(visible).toContain("Computed reason: Milestone Design review is due in 1 day.");
    // 2027-01-18T03:00Z is 10:00 in Asia/Jakarta (UTC+7).
    expect(visible).toContain("Override expires Jan 18, 2027, 10:00 WIB");
    expect(html).toContain('dateTime="2027-01-18T03:00:00Z"');
  });

  it("shows Unknown with its basis as a hollow dot, and no live health when closed", () => {
    const unknown = render(ProjectHealthBadge, {
      health: {
        ...BASE,
        basis: "unknown",
        effective: "unknown",
        label: "Unknown",
        computed: { health: "unknown", label: "Unknown", reason: "No milestone or open blocker to compute health from yet." },
        override: null,
      },
    });
    expect(unknown).toContain('data-tone="unknown"');
    expect(text(unknown)).toBe("Unknown No milestone or open blocker to compute health from yet.");
    const closed = render(ProjectHealthBadge, {
      health: { ...BASE, basis: "closed", effective: null, label: null, computed: null, override: null },
    });
    expect(text(closed)).toBe("No live health Completed and canceled projects have no live health.");
  });
});

describe("ProjectProgressDisplay", () => {
  it("shows a finite weighted bar with its percentage and baseline version", () => {
    const html = render(ProjectProgressDisplay, {
      progress: {
        reportingMode: "finite",
        showProgressBar: true,
        baselineVersion: 2,
        progress: { kind: "known", percent: 40, weightedVerified: 50, totalWeight: 125 },
      },
    });
    expect(html).toContain('data-reporting-mode="finite" data-progress="known"');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="40"');
    expect(html).toContain('style="width:40%"');
    expect(text(html)).toBe("Milestone progress 40% Baseline v2");
  });

  it("shows Unknown with the reason and no bar on a zero denominator or without a baseline", () => {
    for (const [progress, reason] of [
      [{ reportingMode: "finite", baselineVersion: 1, progress: { kind: "unknown", reason: "zero_denominator" } }, "No weighted milestone to measure."],
      [{ reportingMode: "finite", baselineVersion: null, progress: { kind: "unknown", reason: "no_baseline" } }, "No baseline yet."],
    ] as const) {
      const html = render(ProjectProgressDisplay, { progress });
      expect(html).toContain('data-progress="unknown"');
      expect(html).not.toContain("progressbar");
      expect(html).not.toContain("%");
      expect(text(html)).toContain(`Unknown`);
      expect(text(html)).toContain(reason);
    }
  });

  it("lists retainer KPIs with Unknown for a missing actual and never a percentage bar", () => {
    const kpi = (id: string, actual: PeriodKpi["actual"]): PeriodKpi => ({
      id,
      name: `Qualified leads ${id}`,
      periodStart: "2027-01-01",
      periodEnd: "2027-01-31",
      target: 40,
      actual,
      unit: "leads",
      measurementSource: "CRM export",
      version: 1,
    });
    const html = render(ProjectProgressDisplay, {
      progress: { reportingMode: "retainer", showProgressBar: false, periodKpis: [kpi("kpi-1", 32), kpi("kpi-2", "Unknown")] },
    });
    expect(html).toContain('data-reporting-mode="retainer"');
    expect(html).not.toContain("progressbar");
    expect(html).not.toContain("%");
    expect(html).toContain('data-actual="unknown"');
    const unknownRow = html.slice(html.indexOf('data-kpi-id="kpi-2"'));
    expect(text(unknownRow)).toContain("40 leads Unknown CRM export");
    expect(text(unknownRow)).not.toMatch(/\b0 leads\b/);
    expect(text(html)).toContain("Jan 1, 2027 – Jan 31, 2027");
    expect(text(html)).toContain("40 leads 32 leads");
    // Below 768 px the same KPIs read as a stacked list; each variant is hidden at the other width.
    expect(html).toContain('data-slot="period-kpi-table" class="hidden md:block"');
    const list = html.slice(html.indexOf('data-slot="period-kpi-list"'));
    expect(list).toMatch(/^data-slot="period-kpi-list" class="[^"]*\bmd:hidden\b/);
    expect(text(list.slice(list.indexOf('<li data-kpi-item="kpi-2"')))).toBe(
      "Qualified leads kpi-2 Period Jan 1, 2027 – Jan 31, 2027 Target 40 leads Actual Unknown Source CRM export",
    );
  });

  it("reads a retainer without KPIs and the list summary as counts or Unknown, never 0 or %", () => {
    const empty = render(ProjectProgressDisplay, { progress: { reportingMode: "retainer", showProgressBar: false, periodKpis: [] } });
    expect(text(empty)).toBe("Period KPIs Unknown No period KPIs recorded yet.");
    const summary = render(ProjectProgressDisplay, {
      progress: { reportingMode: "retainer", periodKpiCount: 3, unknownActualCount: 1 },
    });
    expect(text(summary)).toBe("Period KPIs 3 period KPIs · 1 unknown actual");
    for (const html of [empty, summary]) {
      expect(html).not.toContain("%");
      expect(html).not.toContain("progressbar");
    }
  });
});

describe("HandoverStatusBadge and CustodyBadge", () => {
  const delivery = { id: "team-delivery", name: "Delivery" };
  const design = { id: "team-design", name: "Design" };

  it("shows the status as a dot plus words", () => {
    const html = render(HandoverStatusBadge, { status: "changes_requested" });
    expect(html).toContain('data-status="changes_requested"');
    expect(html).toContain('data-tone="warning"');
    expect(text(html)).toBe("Changes requested");
  });

  it("names the sending team before Acknowledge and the receiving team after", () => {
    const sending = render(CustodyBadge, { handover: { sendingTeam: delivery, receivingTeam: design, custodyTeam: delivery } });
    expect(sending).toContain('data-custody="sending"');
    expect(text(sending)).toBe("Custody: Delivery (sending team)");
    const receiving = render(CustodyBadge, { handover: { sendingTeam: delivery, receivingTeam: design, custodyTeam: design } });
    expect(receiving).toContain('data-custody="receiving"');
    expect(text(receiving)).toBe("Custody: Design (receiving team)");
  });
});

describe("MilestoneRow", () => {
  const milestone: Milestone = {
    id: "milestone-1",
    name: "Design review",
    criteria: "",
    weight: 30,
    startDate: null,
    targetDate: "2027-01-20",
    status: "verified",
    verifiedAt: "2027-01-19T08:30:00Z",
    verifiedBy: { id: "user-dina", name: "Dina Director" },
    tasks: [
      { taskId: "task-1", title: "Wireframes", status: "done", required: true },
      { taskId: "task-2", title: "Notes", status: "ready", required: false },
    ],
    version: 2,
    allowedActions: { verify: false, editTasks: false },
  };

  it("shows status in words, weight, WIB dates, linked tasks and the verifier", () => {
    const html = render(MilestoneRow, { milestone });
    expect(html).toContain('data-milestone-id="milestone-1" data-status="verified"');
    expect(html).toContain('data-tone="success"');
    expect(text(html)).toBe(
      "Design review Verified Weight 30 Target Jan 20, 2027 1 of 1 required task done Verified by Dina Director Jan 19, 2027, 15:30 WIB",
    );
  });

  it("renders the screen's actions only when given", () => {
    expect(render(MilestoneRow, { milestone, actions: createElement("button", { type: "button" }, "Verify") })).toContain(
      ">Verify</button>",
    );
    expect(render(MilestoneRow, { milestone: { ...milestone, status: "active", verifiedAt: null, verifiedBy: null } })).not.toContain(
      "button",
    );
  });
});

describe("AssignedCommentBar", () => {
  const NONE = { assign: false, acknowledge: false, resolve: false, reopen: false };
  const assignment = (status: CommentAssignment["status"], extra: Partial<CommentAssignment> = {}): CommentAssignment => ({
    id: "assignment-1",
    commentId: "comment-1",
    status,
    assignee: { id: "user-budi", name: "Budi Sample" },
    assignedBy: { id: "user-ana", name: "Ana Example" },
    acknowledgedAt: null,
    resolvedAt: null,
    resolvedBy: null,
    reopenReason: null,
    createdAt: "2027-01-11T03:00:00Z",
    updatedAt: "2027-01-11T03:00:00Z",
    version: 1,
    ...extra,
  });
  const bar = (thread: AssignedThread, pendingAction: AssignmentAction | null = null) =>
    render(AssignedCommentBar, { thread, onAction: () => undefined, pendingAction });
  const buttons = (html: string) => [...html.matchAll(/data-action="([a-z]+)"/g)].map((match) => match[1]);

  it("renders nothing for an unassigned thread the caller cannot assign", () => {
    expect(bar({ id: "comment-1", assignment: null, allowedActions: NONE })).toBe("");
  });

  it("offers Assign only when the server allows it", () => {
    const html = bar({ id: "comment-1", assignment: null, allowedActions: { ...NONE, assign: true } });
    expect(buttons(html)).toEqual(["assign"]);
    expect(text(html)).toBe("Not assigned Assign");
  });

  it("shows the assignment without actions when the server allows none, whatever the status", () => {
    for (const status of ["open", "acknowledged", "resolved"] as const) {
      const html = bar({ id: "comment-1", assignment: assignment(status), allowedActions: NONE });
      expect(html).toContain(`data-assignment="${status}"`);
      expect(buttons(html)).toEqual([]);
      expect(html).not.toContain("<button");
      expect(text(html)).toContain("Assigned to Budi Sample by Ana Example");
    }
  });

  it("offers exactly the allowed actions, even ones the status alone would not suggest", () => {
    const open = bar({ id: "comment-1", assignment: assignment("open"), allowedActions: { ...NONE, acknowledge: true, resolve: true } });
    expect(buttons(open)).toEqual(["acknowledge", "resolve"]);
    expect(text(open)).toBe("Open Assigned to Budi Sample by Ana Example Acknowledge Resolve");
    const onlyResolve = bar({ id: "comment-1", assignment: assignment("open"), allowedActions: { ...NONE, resolve: true } });
    expect(buttons(onlyResolve)).toEqual(["resolve"]);
    const resolved = bar({
      id: "comment-1",
      assignment: assignment("resolved", { resolvedAt: "2027-01-12T02:00:00Z", resolvedBy: { id: "user-budi", name: "Budi Sample" } }),
      allowedActions: { ...NONE, reopen: true },
    });
    expect(buttons(resolved)).toEqual(["reopen"]);
    expect(text(resolved)).toContain("Resolved by Budi Sample Jan 12, 2027, 09:00 WIB");
  });

  it("shows the reopen reason on a reopened assignment", () => {
    const html = bar({ id: "comment-1", assignment: assignment("open", { reopenReason: "Copy still wrong." }), allowedActions: NONE });
    expect(text(html)).toContain("Reopened: Copy still wrong.");
  });

  it("disables every action while one is pending", () => {
    const html = bar(
      { id: "comment-1", assignment: assignment("open"), allowedActions: { ...NONE, acknowledge: true, resolve: true } },
      "resolve",
    );
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(html).toContain('aria-busy="true"');
  });

  it("calls onAction with the action and the thread", () => {
    const thread = { id: "comment-1", assignment: assignment("open"), allowedActions: { ...NONE, acknowledge: true, resolve: true } };
    const calls: [AssignmentAction, AssignedThread][] = [];
    // The bar has no hooks, so its element tree can be walked without a DOM.
    const tree = AssignedCommentBar({ thread, onAction: (action, item) => calls.push([action, item]) });
    const clickable: ReactElement<{ onClick: () => void; "data-action": string }>[] = [];
    const walk = (node: ReactNode): void => {
      if (Array.isArray(node)) {
        node.forEach(walk);
      } else if (isValidElement<{ children?: ReactNode; onClick?: () => void; "data-action"?: string }>(node)) {
        if (node.props["data-action"] !== undefined && node.props.onClick !== undefined) {
          clickable.push(node as ReactElement<{ onClick: () => void; "data-action": string }>);
        }
        walk(node.props.children);
      }
    };
    walk(tree);
    expect(clickable.map((element) => element.props["data-action"])).toEqual(["acknowledge", "resolve"]);
    clickable[1]?.props.onClick();
    expect(calls).toEqual([["resolve", thread]]);
  });
});

describe("WorkloadDisclaimer", () => {
  it("states Capacity: Unknown and that counts are not hours, capacity or performance", () => {
    const html = render(WorkloadDisclaimer, {});
    expect(text(html)).toBe(
      "Capacity: Unknown . Counts of open tasks assigned to each member on projects you can see. Not hours, not capacity and not an employee performance measure.",
    );
    expect(html).toContain('data-slot="workload-disclaimer"');
  });
});

describe("HandoverEscalationBadge", () => {
  const escalatedAt = "2027-01-11T02:30:00Z";

  it("says Escalated with an icon and keeps the WIB time for screen readers by default", () => {
    const html = render(HandoverEscalationBadge, { escalatedAt });
    expect(html).toContain('data-slot="handover-escalation"');
    expect(html).toContain('aria-hidden="true"');
    // 02:30Z is 09:30 in Asia/Jakarta (UTC+7).
    expect(text(html)).toBe("Escalated to leadership on Jan 11, 2027, 09:30 WIB");
    expect(html).toMatch(/<span class="sr-only"> to leadership on <time dateTime="2027-01-11T02:30:00Z">/);
  });

  it("prints the WIB time after the word with timeVisible", () => {
    const html = render(HandoverEscalationBadge, { escalatedAt, timeVisible: true });
    expect(text(html)).toBe("Escalated Jan 11, 2027, 09:30 WIB");
    expect(html).toContain('<time dateTime="2027-01-11T02:30:00Z" class="font-normal tabular-nums">');
    expect(html).not.toContain("sr-only");
  });
});
