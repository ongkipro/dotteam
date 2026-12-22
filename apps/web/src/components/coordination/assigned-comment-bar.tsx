import type { CommentAssignmentStatus } from "@dotteam/shared/contracts/comments";
import { CircleCheck, RotateCcw, UserCheck, UserPlus, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatWibInstant } from "../../app/lib/format";
import { personName } from "../execution/logic/task-labels";
import {
  allowedCommentAssignmentActions,
  COMMENT_ASSIGNMENT_ACTION_LABELS,
  COMMENT_ASSIGNMENT_STATUS_LABELS,
  type AssignedCommentThread,
  type CommentAssignmentAction,
} from "./logic/assigned-comment";
import { StatusDot, type StatusDotTone } from "./status-dot";

// Assignment of a top-level comment (`ui.coordination-kit`, TASK-086,
// `B03-L1-07`, `B03-L2-10`), rendered under a thread through the kit
// `CommentThread`'s `renderThreadFooter` slot. It shows the assignment status,
// assignee and who assigned it, and offers exactly the actions in the
// server's `allowedActions`. The screen runs the write (`useAssignComment`,
// `useCommentAssignmentTransition`) and any assignee or reopen-reason dialog
// from `onAction`. Nothing renders for an unassigned thread without `assign`.

const STATUS_TONES: Readonly<Record<CommentAssignmentStatus, StatusDotTone>> = {
  open: "warning",
  acknowledged: "info",
  resolved: "success",
};

const ACTION_ICONS: Readonly<Record<CommentAssignmentAction, LucideIcon>> = {
  assign: UserPlus,
  acknowledge: UserCheck,
  resolve: CircleCheck,
  reopen: RotateCcw,
};

export interface AssignedCommentBarProps {
  thread: AssignedCommentThread;
  onAction: (action: CommentAssignmentAction, thread: AssignedCommentThread) => void;
  /** The action being sent; every action is disabled meanwhile. */
  pendingAction?: CommentAssignmentAction | null;
  className?: string;
}

export function AssignedCommentBar({ thread, onAction, pendingAction = null, className }: AssignedCommentBarProps) {
  const { assignment } = thread;
  const actions = allowedCommentAssignmentActions(thread.allowedActions);
  if (assignment === null && actions.length === 0) return null;
  return (
    <div
      data-slot="assigned-comment-bar"
      data-comment-id={thread.id}
      data-assignment={assignment?.status ?? "none"}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-canvas px-3 py-2 text-sm md:flex-row md:items-center md:justify-between",
        className,
      )}
    >
      {assignment === null ? (
        <span className="text-text-secondary">Not assigned</span>
      ) : (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span data-slot="assignment-status" className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <StatusDot tone={STATUS_TONES[assignment.status]} />
              {COMMENT_ASSIGNMENT_STATUS_LABELS[assignment.status]}
            </span>
            <span className="min-w-0 break-words text-text-secondary [overflow-wrap:anywhere]">
              Assigned to {personName(assignment.assignee.name)} by {personName(assignment.assignedBy.name)}
            </span>
          </span>
          {assignment.status === "resolved" && assignment.resolvedAt !== null ? (
            <span className="text-text-muted">
              Resolved
              {assignment.resolvedBy === null ? null : ` by ${personName(assignment.resolvedBy.name)}`}{" "}
              <time dateTime={assignment.resolvedAt} className="tabular-nums">
                {formatWibInstant(assignment.resolvedAt)}
              </time>
            </span>
          ) : null}
          {assignment.status !== "resolved" && assignment.reopenReason !== null ? (
            <span className="break-words text-text-muted [overflow-wrap:anywhere]">
              Reopened: {assignment.reopenReason}
            </span>
          ) : null}
        </div>
      )}
      {actions.length === 0 ? null : (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => {
            const Icon = ACTION_ICONS[action];
            return (
              <Button
                key={action}
                type="button"
                variant="outline"
                size="sm"
                data-action={action}
                className="h-11 md:h-8"
                disabled={pendingAction !== null}
                aria-busy={pendingAction === action ? true : undefined}
                onClick={() => onAction(action, thread)}
              >
                <Icon aria-hidden="true" />
                {COMMENT_ASSIGNMENT_ACTION_LABELS[action]}
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}
