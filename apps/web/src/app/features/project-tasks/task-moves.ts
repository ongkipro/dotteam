import { allowedTaskTransitions, transitionTask, type OrgRole, type TaskStatus } from "@dotteam/shared";
import { TASK_STATUSES, type TaskDetail } from "@dotteam/shared/contracts/tasks";
import { taskStatusLabel } from "@/components/execution/logic/task-labels";
import { transitionAction, type TransitionAction } from "../task-detail/task-detail-model";

// Status moves of the project Tasks tab (`ui.project-tasks`, `B02-L2-11`):
// the "Move to" menu and a board drop both end in the one task transition
// command. A target is offered only when the reloaded task's
// `allowedActions.transitions` lists it; every other status is shown
// disabled with its reason. Start and Mark ready are sent at once; a gated
// target (submit with its evidence, a reason for Request changes, Reopen and
// Cancel, the Accept sign-off) opens the task detail's transition dialog.
// The server decides again on every write.

/** Projects whose tasks no longer change (`B02-L2-05`). */
const CLOSED_PROJECT_LIFECYCLES: ReadonlySet<string> = new Set(["completed", "canceled"]);

export function isClosedProjectLifecycle(lifecycle: string): boolean {
  return CLOSED_PROJECT_LIFECYCLES.has(lifecycle);
}

export const PROJECT_CLOSED_MOVE_REASON = "The project is closed, so its tasks cannot change.";

/** The signed-in member as the shared transition rules read it. */
export interface MoveActor {
  userId: string;
  role: OrgRole;
}

export type MoveTarget =
  | { to: TaskStatus; kind: "direct"; action: TransitionAction }
  | { to: TaskStatus; kind: "dialog"; action: TransitionAction }
  | { to: TaskStatus; kind: "disabled"; reason: string };

/** Moves that are sent without a dialog: they need no evidence, reason or sign-off. */
function isDirectMove(from: TaskStatus, to: TaskStatus): boolean {
  return (from === "backlog" && to === "ready") || (from === "ready" && to === "in_progress");
}

/** Moves the domain refuses without one accountable assignee (triage, start, submit). */
function needsAssignee(from: TaskStatus, to: TaskStatus): boolean {
  return (
    (from === "backlog" && to === "ready") ||
    (from === "ready" && to === "in_progress") ||
    (from === "in_progress" && to === "in_review")
  );
}

function joinOr(labels: readonly string[]): string {
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
}

/** Why a status is not a next step from `from` at all. */
function unreachableReason(from: TaskStatus): string {
  const next = allowedTaskTransitions(from).map(taskStatusLabel);
  return next.length === 0
    ? `${taskStatusLabel(from)} tasks cannot move.`
    : `${taskStatusLabel(from)} tasks move to ${joinOr(next)}.`;
}

/** Why the actor's role may not make a reachable move (the shared rule's own words). */
function roleReason(task: TaskDetail, to: TaskStatus, actor: MoveActor): string {
  const outcome = transitionTask({
    task: { status: task.status, assignee_id: task.assignee?.id ?? null, reviewer_id: task.reviewer?.id ?? null },
    to,
    actor: { id: actor.userId, role: actor.role, capabilities: [] },
  });
  if (!outcome.ok && outcome.error.code === "FORBIDDEN") return outcome.error.message;
  return "You cannot move this task there.";
}

/** One entry per other status, in flow order. */
export function moveTargets(task: TaskDetail, actor: MoveActor, projectLifecycle: string | undefined): MoveTarget[] {
  return TASK_STATUSES.filter((to) => to !== task.status).map((to): MoveTarget => moveTarget(task, to, actor, projectLifecycle));
}

/** What a move of `task` to `to` does now. */
export function moveTarget(
  task: TaskDetail,
  to: TaskStatus,
  actor: MoveActor,
  projectLifecycle: string | undefined,
): MoveTarget {
  if (!allowedTaskTransitions(task.status).includes(to)) {
    return { to, kind: "disabled", reason: unreachableReason(task.status) };
  }
  if (projectLifecycle !== undefined && isClosedProjectLifecycle(projectLifecycle)) {
    return { to, kind: "disabled", reason: PROJECT_CLOSED_MOVE_REASON };
  }
  if (!task.allowedActions.transitions.includes(to)) {
    return { to, kind: "disabled", reason: roleReason(task, to, actor) };
  }
  if (task.assignee === null && needsAssignee(task.status, to)) {
    return { to, kind: "disabled", reason: "Assign someone first: a task needs one accountable assignee." };
  }
  const action = transitionAction(task.status, to);
  return { to, kind: isDirectMove(task.status, to) ? "direct" : "dialog", action };
}
