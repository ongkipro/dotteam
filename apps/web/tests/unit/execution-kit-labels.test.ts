import { TASK_STATUS_LABELS } from "@dotteam/shared";
import { TASK_PRIORITIES, TASK_STATUSES, type TaskPriority } from "@dotteam/shared/contracts/tasks";
import { describe, expect, it } from "vitest";
import {
  dueDateDisplay,
  dueDateState,
  NO_DUE_DATE_LABEL,
  wibToday,
} from "../../src/components/execution/logic/due-date";
import {
  compareTaskPriority,
  personInitials,
  taskAssigneeDisplay,
  TASK_PRIORITY_LABELS,
  taskPriorityLabel,
  taskStatusLabel,
} from "../../src/components/execution/logic/task-labels";

// `ui.execution-kit` (TASK-067): fixed label text, priority order, assignee
// text, and due-date state against today in WIB (DEC-013, `B02-L2-18`/`19`).

describe("task labels", () => {
  it("shows every status with its TASK_STATUS_LABELS text", () => {
    expect(TASK_STATUSES.map(taskStatusLabel)).toEqual([
      "Backlog",
      "Ready",
      "In progress",
      "In review",
      "Done",
      "Canceled",
    ]);
    for (const status of TASK_STATUSES) {
      expect(taskStatusLabel(status)).toBe(TASK_STATUS_LABELS[status]);
    }
  });

  it("names the fixed priorities P0 Urgent to P3 Low", () => {
    expect(TASK_PRIORITIES.map(taskPriorityLabel)).toEqual(["P0 Urgent", "P1 High", "P2 Normal", "P3 Low"]);
    expect(Object.keys(TASK_PRIORITY_LABELS)).toHaveLength(TASK_PRIORITIES.length);
  });

  it("orders priorities most urgent first", () => {
    const shuffled: TaskPriority[] = [2, 3, 0, 1, 2];
    expect(shuffled.toSorted(compareTaskPriority).map(taskPriorityLabel)).toEqual([
      "P0 Urgent",
      "P1 High",
      "P2 Normal",
      "P2 Normal",
      "P3 Low",
    ]);
  });

  it("names the assignee, Unassigned, or Needs reassignment with the former name", () => {
    const ana = { id: "user-ana", name: "Ana Example" };
    expect(taskAssigneeDisplay({ assignee: ana, needsReassignment: false })).toEqual({
      kind: "assigned",
      name: "Ana Example",
    });
    expect(taskAssigneeDisplay({ assignee: null, needsReassignment: false })).toEqual({
      kind: "unassigned",
      text: "Unassigned",
    });
    expect(taskAssigneeDisplay({ assignee: ana, needsReassignment: true })).toEqual({
      kind: "needs_reassignment",
      text: "Needs reassignment",
      formerName: "Ana Example",
    });
    expect(taskAssigneeDisplay({ assignee: { id: "user-blank", name: "  " }, needsReassignment: false })).toEqual({
      kind: "assigned",
      name: "Unnamed member",
    });
  });

  it("derives avatar initials from up to two words", () => {
    expect(personInitials("Ana Example Putri")).toBe("AE");
    expect(personInitials("budi")).toBe("B");
    expect(personInitials("   ")).toBe("?");
  });
});

describe("due date against today in WIB", () => {
  it("turns the WIB day at 17:00Z, not at UTC midnight", () => {
    expect(wibToday(Date.parse("2027-01-10T16:59:59Z"))).toBe("2027-01-10");
    expect(wibToday(Date.parse("2027-01-10T17:00:00Z"))).toBe("2027-01-11");
  });

  it("is scheduled one second before the WIB day of the due date, due today at its start, overdue the next WIB day", () => {
    const due = "2027-01-11";
    expect(dueDateDisplay(due, "in_progress", wibToday(Date.parse("2027-01-10T16:59:59Z")))).toEqual({
      state: "scheduled",
      text: "Due Jan 11, 2027",
    });
    expect(dueDateDisplay(due, "in_progress", wibToday(Date.parse("2027-01-10T17:00:00Z")))).toEqual({
      state: "today",
      text: "Due today · Jan 11, 2027",
    });
    // 23:59:59 WIB on the due day is still today.
    expect(dueDateState(due, "in_progress", wibToday(Date.parse("2027-01-11T16:59:59Z")))).toBe("today");
    expect(dueDateDisplay(due, "in_progress", wibToday(Date.parse("2027-01-11T17:00:00Z")))).toEqual({
      state: "overdue",
      text: "Overdue · Jan 11, 2027",
    });
  });

  it("never marks done or canceled tasks overdue or due today", () => {
    for (const status of ["done", "canceled"] as const) {
      expect(dueDateDisplay("2027-01-01", status, "2027-01-11")).toEqual({
        state: "scheduled",
        text: "Due Jan 1, 2027",
      });
      expect(dueDateState("2027-01-11", status, "2027-01-11")).toBe("scheduled");
    }
    for (const status of ["backlog", "ready", "in_progress", "in_review"] as const) {
      expect(dueDateState("2027-01-01", status, "2027-01-11")).toBe("overdue");
    }
  });

  it("shows an undated task as No due date in any status", () => {
    for (const status of TASK_STATUSES) {
      expect(dueDateDisplay(null, status, "2027-01-11")).toEqual({ state: "none", text: NO_DUE_DATE_LABEL });
    }
    expect(NO_DUE_DATE_LABEL).toBe("No due date");
  });
});
