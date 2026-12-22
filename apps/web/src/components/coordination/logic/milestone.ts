import type { Milestone, MilestoneStatus } from "@dotteam/shared/contracts/milestones";

// Display text of a baseline milestone (`ui.coordination-kit`, TASK-086,
// DEC-024, `B03-L2-05`): status in words, weight in the current baseline and
// how many linked required tasks are done.

export const MILESTONE_STATUS_LABELS: Readonly<Record<MilestoneStatus, string>> = {
  active: "Active",
  verified: "Verified",
  excluded: "Excluded",
};

export function milestoneStatusLabel(status: MilestoneStatus): string {
  return MILESTONE_STATUS_LABELS[status];
}

/** `2 of 3 required tasks done`, `1 linked task (optional)` or `No linked tasks`. */
export function milestoneTaskSummary(tasks: Milestone["tasks"]): string {
  if (tasks.length === 0) return "No linked tasks";
  const required = tasks.filter((task) => task.required);
  if (required.length === 0) {
    return `${tasks.length} linked task${tasks.length === 1 ? "" : "s"} (optional)`;
  }
  const done = required.filter((task) => task.status === "done").length;
  return `${done} of ${required.length} required task${required.length === 1 ? "" : "s"} done`;
}
