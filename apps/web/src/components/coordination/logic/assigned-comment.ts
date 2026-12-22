import type {
  CommentAssignmentAllowedActions,
  CommentAssignmentStatus,
  CommentThread,
} from "@dotteam/shared/contracts/comments";

// Display model of a top-level comment's assignment (`ui.coordination-kit`,
// TASK-086, `B03-L1-07`, `B03-L2-10`). The actions offered are exactly the
// server's `allowedActions`; the client never derives authority from the
// assignment status, the viewer's role or who assigned it.

export const COMMENT_ASSIGNMENT_ACTIONS = ["assign", "acknowledge", "resolve", "reopen"] as const;
export type CommentAssignmentAction = (typeof COMMENT_ASSIGNMENT_ACTIONS)[number];

export const COMMENT_ASSIGNMENT_ACTION_LABELS: Readonly<Record<CommentAssignmentAction, string>> = {
  assign: "Assign",
  acknowledge: "Acknowledge",
  resolve: "Resolve",
  reopen: "Reopen",
};

export const COMMENT_ASSIGNMENT_STATUS_LABELS: Readonly<Record<CommentAssignmentStatus, string>> = {
  open: "Open",
  acknowledged: "Acknowledged",
  resolved: "Resolved",
};

/** The fields of a thread the assigned-comment bar reads. */
export type AssignedCommentThread = Pick<CommentThread, "id" | "assignment" | "allowedActions">;

/** The actions the server allows now, in a fixed order. */
export function allowedCommentAssignmentActions(
  allowedActions: CommentAssignmentAllowedActions,
): CommentAssignmentAction[] {
  return COMMENT_ASSIGNMENT_ACTIONS.filter((action) => allowedActions[action]);
}
