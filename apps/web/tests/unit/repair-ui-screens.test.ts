import { describe, expect, it } from "vitest";
import {
  primaryVerifyMilestoneId,
  unfinishedRequiredTasks,
} from "../../src/app/features/project-timeline/timeline-logic";
import { formatRoleLabel } from "../../src/app/lib/format";

describe("REPAIR-UI-SCREENS unit checks (F-07, F-14, R2-2)", () => {
  it("F-14: formatRoleLabel capitalizes standalone role labels while keeping acronyms intact", () => {
    expect(formatRoleLabel("owner")).toBe("Owner");
    expect(formatRoleLabel("director")).toBe("Director");
    expect(formatRoleLabel("cto")).toBe("CTO");
    expect(formatRoleLabel("staff")).toBe("Staff");
  });

  it("F-07: primaryVerifyMilestoneId picks the first verifiable milestone with zero open required tasks", () => {
    expect(primaryVerifyMilestoneId([])).toBeNull();
    expect(
      primaryVerifyMilestoneId([
        {
          id: "m1",
          tasks: [{ taskId: "t1", title: "Open", status: "in_progress", required: true }],
          allowedActions: { verify: true, editTasks: true },
        },
        {
          id: "m2",
          tasks: [{ taskId: "t2", title: "Optional open", status: "todo", required: false }],
          allowedActions: { verify: false, editTasks: true },
        },
      ]),
    ).toBeNull();
    expect(
      primaryVerifyMilestoneId([
        {
          id: "m1",
          tasks: [{ taskId: "t1", title: "Open", status: "in_progress", required: true }],
          allowedActions: { verify: true, editTasks: true },
        },
        {
          id: "m2",
          tasks: [{ taskId: "t2", title: "Done", status: "done", required: true }],
          allowedActions: { verify: true, editTasks: true },
        },
        {
          id: "m3",
          tasks: [],
          allowedActions: { verify: true, editTasks: true },
        },
      ]),
    ).toBe("m2");
  });

  it("R2-2: unfinishedRequiredTasks ignores canceled required tasks, matching server milestone_tasks_done", () => {
    const donePlusCanceled = {
      id: "m-mixed",
      tasks: [
        { taskId: "t-done", title: "Done task", status: "done", required: true },
        { taskId: "t-cancel", title: "Canceled task", status: "canceled", required: true },
      ],
      allowedActions: { verify: true, editTasks: true },
    };
    expect(unfinishedRequiredTasks(donePlusCanceled)).toEqual([]);
    expect(primaryVerifyMilestoneId([donePlusCanceled])).toBe("m-mixed");

    const onlyCanceled = {
      id: "m-canceled",
      tasks: [{ taskId: "t-cancel-only", title: "Only canceled", status: "canceled", required: true }],
      allowedActions: { verify: true, editTasks: true },
    };
    expect(unfinishedRequiredTasks(onlyCanceled)).toEqual([]);
    expect(primaryVerifyMilestoneId([onlyCanceled])).toBe("m-canceled");
  });
});
