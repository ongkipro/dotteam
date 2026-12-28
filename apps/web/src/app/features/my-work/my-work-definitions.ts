import type { MyWorkGroup, MyWorkGroupItems, MyWorkItem, MyWorkResponse } from "@dotteam/shared/contracts/inbox";
import { neverRead, type AttentionRead } from "../workspace-overview/attention-state";
import { taskDetailSearchSchema } from "../task-detail/task-detail-sheet";

// UI-05 My Work rules (`ui.my-work`, TASK-071, `B02-L2-19`): the API's groups
// in its order, empty groups hidden, and which quick actions a row offers.
// The server decides again on every write; a refused Start is shown inline.

/** `/app/work` search: only `?task=<id>`, the open `TaskDetailSheet`. */
export const myWorkSearchSchema = taskDetailSearchSchema;

/** Group headings in the API's order (`MY_WORK_GROUPS`, docs/spec/04 UI-05). */
export const MY_WORK_GROUP_HEADINGS: Readonly<Record<MyWorkGroup, string>> = {
  review: "Needs my review",
  overdue: "Overdue",
  today: "Due today",
  next_7_days: "Next 7 days",
  later: "Later",
  no_date: "No due date",
  not_ready: "Not ready",
};

/** Groups that mean "something needs me today"; none of them filled is "all caught up". */
const TODAY_GROUPS: readonly MyWorkGroup[] = ["review", "overdue", "today"];

/** The groups that hold at least one task, in the API's order. */
export function visibleMyWorkGroups(work: MyWorkResponse): MyWorkGroupItems[] {
  return work.groups.filter((group) => group.items.length > 0);
}

/** `data-my-work-state` of the page. */
export type MyWorkState = "loading" | "error" | "nothing-assigned" | "ready";

export function myWorkState(query: AttentionRead & { data: MyWorkResponse | undefined }): MyWorkState {
  if (query.data === undefined) return neverRead(query) ? "error" : "loading";
  return visibleMyWorkGroups(query.data).length === 0 ? "nothing-assigned" : "ready";
}

/** Assigned work exists, but nothing waits for review, is overdue or is due today. */
export function isAllCaughtUp(work: MyWorkResponse): boolean {
  return (
    visibleMyWorkGroups(work).length > 0 &&
    work.groups.every((group) => !TODAY_GROUPS.includes(group.group) || group.items.length === 0)
  );
}

/**
 * Start is offered on the caller's own `ready` task only (the assignee moves
 * Ready → In progress); a review-queue row or another member's task has none.
 */
export function canStartFromMyWork(item: MyWorkItem, userId: string): boolean {
  return item.status === "ready" && item.assignee?.id === userId && !item.needsReassignment;
}
