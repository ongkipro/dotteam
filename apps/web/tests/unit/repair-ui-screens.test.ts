import { isoWeekdayOf } from "@dotteam/shared/contracts/coordination";
import { describe, expect, it } from "vitest";
import {
  addCalendarMonths,
  calendarGridCells,
  calendarRangeOf,
  canShiftAnchor,
  daysOf,
  monthEndOf,
  periodTitle,
  shiftAnchor,
} from "../../src/app/features/calendar/calendar-search";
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

describe("REPAIR-UI-LOWS-B: calendar weekday alignment", () => {
  it("F4 / G4: aligns every day under its real ISO weekday at 0100-01-01 and 9999-12-31 with no week overlap", () => {
    expect(isoWeekdayOf("0100-01-01")).toBe(5); // Friday
    const lowWeek = calendarRangeOf("week", "0100-01-01");
    expect(lowWeek).toEqual({ from: "0100-01-01", to: "0100-01-03" });
    expect(shiftAnchor("week", "0100-01-01", 1)).toBe("0100-01-04");
    expect(calendarRangeOf("week", shiftAnchor("week", "0100-01-01", 1))).toEqual({
      from: "0100-01-04",
      to: "0100-01-10",
    });

    for (const [view, anchor] of [
      ["month", "0100-01-01"],
      ["week", "0100-01-01"],
      ["month", "9999-12-31"],
      ["week", "9999-12-31"],
    ] as const) {
      const range = calendarRangeOf(view, anchor);
      const cells = calendarGridCells(range);
      expect(cells.length % 7).toBe(0);
      for (const [index, day] of cells.entries()) {
        if (day !== null) {
          expect((index % 7) + 1, `${view} ${anchor} index ${index} (${day})`).toBe(isoWeekdayOf(day));
        }
      }
    }

    expect(canShiftAnchor("month", "0100-01-01", -1)).toBe(false);
    expect(canShiftAnchor("month", "0100-01-01", 1)).toBe(true);
    expect(canShiftAnchor("week", "0100-01-01", -1)).toBe(false);
    expect(canShiftAnchor("week", "0100-01-01", 1)).toBe(true);
    expect(canShiftAnchor("month", "9999-12-31", 1)).toBe(false);
    expect(canShiftAnchor("month", "9999-12-31", -1)).toBe(true);
    expect(canShiftAnchor("week", "9999-12-31", 1)).toBe(false);
    expect(canShiftAnchor("week", "9999-12-31", -1)).toBe(true);
    expect(canShiftAnchor("month", "0100-02-01", -1)).toBe(true);
    expect(canShiftAnchor("week", "0100-01-04", -1)).toBe(true);
    expect(canShiftAnchor("month", "9999-11-01", 1)).toBe(true);
    expect(canShiftAnchor("week", "9999-12-26", 1)).toBe(true);
  });
});

describe("REPAIR-UI-LOWS item 8: calendar date boundary clamping", () => {
  it("clamps month and week ranges, daysOf, monthEndOf, periodTitle, and shiftAnchor at 9999-12-31 and 0100-01-01", () => {
    expect(monthEndOf("9999-12-31")).toBe("9999-12-31");
    expect(addCalendarMonths("9999-12-31", 1)).toBe("9999-12-01");
    expect(shiftAnchor("month", "9999-12-31", 1)).toBe("9999-12-01");
    expect(shiftAnchor("week", "9999-12-31", 1)).toBe("9999-12-31");

    const monthRange = calendarRangeOf("month", "9999-12-31");
    expect(monthRange.from).toBe("9999-11-29");
    expect(monthRange.to).toBe("9999-12-31");
    const monthDays = daysOf(monthRange);
    expect(monthDays.at(-1)).toBe("9999-12-31");
    expect(monthDays.length).toBeGreaterThanOrEqual(31);

    const weekRange = calendarRangeOf("week", "9999-12-31");
    expect(weekRange.from).toBe("9999-12-27");
    expect(weekRange.to).toBe("9999-12-31");
    expect(daysOf(weekRange)).toEqual([
      "9999-12-27",
      "9999-12-28",
      "9999-12-29",
      "9999-12-30",
      "9999-12-31",
    ]);
    expect(periodTitle("week", "9999-12-31")).toContain("9999");

    expect(addCalendarMonths("0100-01-01", -1)).toBe("0100-01-01");
    expect(shiftAnchor("month", "0100-01-01", -1)).toBe("0100-01-01");
    expect(shiftAnchor("week", "0100-01-01", -1)).toBe("0100-01-01");
    const lowRange = calendarRangeOf("week", "0100-01-01");
    expect(lowRange).toEqual({ from: "0100-01-01", to: "0100-01-03" });
    expect(daysOf(lowRange)).toEqual(["0100-01-01", "0100-01-02", "0100-01-03"]);
  });
});
