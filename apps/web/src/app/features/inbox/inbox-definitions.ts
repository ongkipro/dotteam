import { INBOX_TABS, type InboxItem, type InboxItemKind, type InboxTab } from "@dotteam/shared/contracts/inbox";
import { formatCalendarDate } from "../../lib/format";

// Labels, search and link rules of the Inbox screen (`ui.inbox`, TASK-070,
// AC-04, AC-14, `B02-L2-17`). Everything shown comes from the item the API
// returned for the caller now: titles, names and `resolved` are read at
// request time, so nothing here survives access loss.

/** Tab labels in display order ("Action needed" first). */
export const INBOX_TAB_LABELS: Readonly<Record<InboxTab, string>> = {
  action: "Action needed",
  updates: "Updates",
};

/** Empty state per tab. */
export const INBOX_EMPTY_STATES: Readonly<Record<InboxTab, { title: string; description: string }>> = {
  action: {
    title: "Nothing needs your action.",
    description: "Assignments, review requests and blockers for you appear here.",
  },
  updates: {
    title: "No updates for you.",
    description: "Mentions and accepted or reopened tasks appear here.",
  },
};

/** What happened, as the row's kind label. */
export const INBOX_KIND_LABELS: Readonly<Record<InboxItemKind, string>> = {
  task_assigned: "Assigned to you",
  review_requested: "Review requested",
  changes_requested: "Changes requested",
  blocker_assigned: "Blocker assigned to you",
  mentioned: "Mentioned you",
  task_accepted: "Task accepted",
  task_reopened: "Task reopened",
  handover_offered: "Handover offered",
  handover_changes_requested: "Handover changes requested",
  handover_escalated: "Handover escalated",
  comment_assigned: "Comment assigned to you",
  handover_acknowledged: "Handover acknowledged",
};

/** Who caused the item; the scheduled handover escalation has no actor. */
export function inboxActorName(item: InboxItem): string {
  return item.actor === null ? "System" : item.actor.name;
}

/** `/app/inbox` search: `tab` is `updates` or absent (Action needed). */
export interface InboxSearch {
  tab?: "updates";
}

/** Any value but `updates` falls back to the default Action needed tab. */
export function validateInboxSearch(search: Record<string, unknown>): InboxSearch {
  return search.tab === "updates" ? { tab: "updates" } : {};
}

export function inboxTabOf(search: InboxSearch): InboxTab {
  return search.tab ?? INBOX_TABS[0];
}

/** Where opening an item leads: the source task, the project's Updates tab, else the project. */
export type InboxItemTarget =
  | { kind: "task"; taskId: string }
  | { kind: "update"; projectId: string }
  | { kind: "project"; projectId: string };

export function inboxItemTarget(item: InboxItem): InboxItemTarget {
  if (item.task !== null) {
    return { kind: "task", taskId: item.task.id };
  }
  if (item.update !== null) {
    return { kind: "update", projectId: item.project.id };
  }
  return { kind: "project", projectId: item.project.id };
}

/** The current source title: the task title, the update's period, else the project name. */
export function inboxItemTitle(item: InboxItem): string {
  if (item.task !== null) {
    return item.task.title;
  }
  if (item.update !== null) {
    return `Update for ${formatCalendarDate(item.update.periodStart)} – ${formatCalendarDate(item.update.periodEnd)}`;
  }
  return item.project.name;
}
