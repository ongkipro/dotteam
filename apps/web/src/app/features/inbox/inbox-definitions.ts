import type { ConversationKind } from "@dotteam/shared/contracts/conversations";
import {
  INBOX_TABS,
  type InboxFilter,
  type InboxItem,
  type InboxItemKind,
  type InboxTab,
  type MessageInboxItem,
} from "@dotteam/shared/contracts/inbox";
import { formatCalendarDate } from "../../lib/format";

// Labels, search and link rules of the Inbox screen (`ui.inbox`, TASK-070,
// AC-04, AC-14, `B02-L2-17`). Everything shown comes from the item the API
// returned for the caller now: titles, names and `resolved` are read at
// request time, so nothing here survives access loss. TASK-093: the Batch 03
// handover and assigned-comment kinds (`B03-L2-08`–`10`) link to the
// project's Handovers tab with the handover open, or to the commented task or
// update. TASK-113: a message item names its conversation; since TASK-190 it
// opens the message there, with this tab and filter as the way back.

/** Tab labels in display order ("Action needed" first). */
export const INBOX_TAB_LABELS: Readonly<Record<InboxTab, string>> = {
  action: "Action needed",
  updates: "Updates",
};

/** Empty state per tab. */
export const INBOX_EMPTY_STATES: Readonly<Record<InboxTab, { title: string; description: string }>> = {
  action: {
    title: "Nothing needs your action.",
    description: "Assignments, review requests, blockers, handovers and assigned comments for you appear here.",
  },
  updates: {
    title: "No updates for you.",
    description: "Mentions, accepted or reopened tasks and acknowledged handovers appear here.",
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
  message_mentioned: "Mentioned you in a message",
  message_replied: "Replied in a thread",
  workflow_step_assigned: "Workflow step assigned to you",
  workflow_step_review_requested: "Workflow step waiting for approval",
  workflow_step_returned: "Workflow step returned to you",
  workflow_run_failed: "Workflow run failed",
  request_triage_requested: "Request waiting for triage",
  request_decided: "Your request was decided",
  scope_change_decision_requested: "Scope change waiting for a decision",
  scope_change_decided: "Your scope change was decided",
};

/** What a message item's conversation is, where other items name their project. */
export const INBOX_CONVERSATION_LABELS: Readonly<Record<ConversationKind, string>> = {
  team: "Team channel",
  project: "Project discussion",
};

/** Every item about a record of a project. */
export type ProjectInboxItem = Exclude<InboxItem, MessageInboxItem>;

/** Who caused the item; the scheduled handover escalation has no actor. */
export function inboxActorName(item: InboxItem): string {
  return item.actor === null ? "System" : item.actor.name;
}

/** `/app/inbox` search: `tab` is `updates` or absent (Action needed); only Updates has the Messages filter. */
export interface InboxSearch {
  tab?: "updates";
  filter?: InboxFilter;
}

/** Any value but `updates` falls back to the default Action needed tab, any other filter to none. */
export function validateInboxSearch(search: { tab?: unknown; filter?: unknown }): InboxSearch {
  if (search.tab !== "updates") return {};
  return { tab: "updates", ...(search.filter === "messages" && { filter: "messages" }) };
}

export function inboxTabOf(search: InboxSearch): InboxTab {
  return search.tab ?? INBOX_TABS[0];
}

/**
 * Where opening an item leads: the handover (open on the project's Handovers
 * tab), the source task, the project's Updates tab, else the project.
 */
export type InboxItemTarget =
  | { kind: "handover"; projectId: string; handoverId: string }
  | { kind: "task"; taskId: string }
  | { kind: "update"; projectId: string }
  | { kind: "project"; projectId: string };

export function inboxItemTarget(item: ProjectInboxItem): InboxItemTarget {
  if (item.handover !== null) {
    return { kind: "handover", projectId: item.project.id, handoverId: item.handover.id };
  }
  if (item.task !== null) {
    return { kind: "task", taskId: item.task.id };
  }
  if (item.update !== null) {
    return { kind: "update", projectId: item.project.id };
  }
  return { kind: "project", projectId: item.project.id };
}

/** The current source title: the conversation, the handover or task title, the update's period, else the project name. */
export function inboxItemTitle(item: InboxItem): string {
  if (item.project === null) {
    return item.conversation.name;
  }
  if (item.handover !== null) {
    return item.handover.title;
  }
  if (item.task !== null) {
    return item.task.title;
  }
  if (item.update !== null) {
    return `Update for ${formatCalendarDate(item.update.periodStart)} – ${formatCalendarDate(item.update.periodEnd)}`;
  }
  return item.project.name;
}

/**
 * The escalation time to badge (`B03-L2-09`): the escalation item itself, or
 * an offer still waiting for Acknowledge whose handover was escalated.
 */
export function inboxEscalatedAt(item: InboxItem): string | null {
  if (item.handover === null) return null;
  if (item.kind === "handover_escalated") return item.handover.escalatedAt ?? item.createdAt;
  if (item.kind === "handover_offered" && item.resolved === false) return item.handover.escalatedAt;
  return null;
}
