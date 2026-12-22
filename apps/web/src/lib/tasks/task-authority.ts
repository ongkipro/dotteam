import {
  allowedTaskTransitions,
  isLeader,
  isTerminalTaskStatus,
  transitionTask,
  type ProjectLifecycle,
  type TaskStatus,
} from "@dotteam/shared";
import {
  TASK_EDITABLE_FIELDS,
  type TaskAllowedActions,
  type TaskEditableField,
} from "@dotteam/shared/contracts/tasks";
import type { MemberRole } from "../../db/schema";
import { TASK_WRITABLE_PROJECT_LIFECYCLES } from "../../db/guarded-root-conditions";

// TASK-060 task authority (`domain.tasks`, DEC-020 refined by `B02-L2-01`,
// `B02-L2-02`, `B02-L2-04`, `B02-L2-05`). Pure checks over the actor's role
// and one task as loaded on this request. Visibility is not decided here: the
// caller has already read the task through the TASK-050 predicate, and every
// write also ANDs `actor_sees_project` into its SQL.

/** The acting member: user id and role from `loadActorScope()`. */
export interface TaskActor {
  userId: string;
  role: MemberRole;
}

/** The task fields authority depends on. */
export interface TaskAuthoritySubject {
  status: TaskStatus;
  assigneeUserId: string | null;
  reviewerUserId: string | null;
  createdByUserId: string;
  projectLifecycle: ProjectLifecycle;
}

/** `Director`, `CTO` and `owner` hold task triage, priority, dates and assignment. */
export function isTaskLeader(actor: TaskActor): boolean {
  return isLeader({ id: actor.userId, role: actor.role, capabilities: [] });
}

/** Task writes are accepted on `draft`, `active` and `on_hold` projects only (`B02-L2-05`). */
export function projectAcceptsTaskWrites(lifecycle: ProjectLifecycle): boolean {
  return (TASK_WRITABLE_PROJECT_LIFECYCLES as readonly string[]).includes(lifecycle);
}

/**
 * The `Staff` creator grant: title and description while the task the actor
 * created is still unassigned in `backlog`.
 */
export function isUnassignedBacklogCreator(actor: TaskActor, task: TaskAuthoritySubject): boolean {
  return task.createdByUserId === actor.userId && task.assigneeUserId === null && task.status === "backlog";
}

/**
 * Fields the actor may change with `PATCH` (`B02-L2-02`): leaders all; the
 * assignee the description; the creator title and description while the task
 * is unassigned in `backlog`; anyone else nothing.
 */
export function editableTaskFields(actor: TaskActor, task: TaskAuthoritySubject): TaskEditableField[] {
  if (isTaskLeader(actor)) {
    return [...TASK_EDITABLE_FIELDS];
  }
  const fields = new Set<TaskEditableField>();
  if (task.assigneeUserId === actor.userId) {
    fields.add("description");
  }
  if (isUnassignedBacklogCreator(actor, task)) {
    fields.add("title");
    fields.add("description");
  }
  return TASK_EDITABLE_FIELDS.filter((field) => fields.has(field));
}

/**
 * Status targets the actor's role may request from the current status: every
 * `transitionTask` outcome except `FORBIDDEN`. A gate outcome (missing
 * evidence, reason or assignee) still lists the target, because the gate is
 * decided when the transition is sent.
 */
export function roleTransitionTargets(actor: TaskActor, task: TaskAuthoritySubject): TaskStatus[] {
  return allowedTaskTransitions(task.status).filter((to) => {
    const outcome = transitionTask({
      task: { status: task.status, assignee_id: task.assigneeUserId, reviewer_id: task.reviewerUserId },
      to,
      actor: { id: actor.userId, role: actor.role, capabilities: [] },
    });
    return outcome.ok || outcome.error.code !== "FORBIDDEN";
  });
}

/**
 * `allowedActions` of the task detail; nothing on a `completed` or `canceled`
 * project. `raiseBlockerAuthority` is `canRaiseBlocker` from
 * `blocker-authority.ts` for this actor and task (TASK-083); a blocker is
 * raised only on a task that is not `done` or `canceled`, as
 * `blocker-commands.ts` refuses it.
 */
export function taskAllowedActions(
  actor: TaskActor,
  task: TaskAuthoritySubject,
  raiseBlockerAuthority: boolean,
): TaskAllowedActions {
  if (!projectAcceptsTaskWrites(task.projectLifecycle)) {
    return {
      edit: [],
      assign: false,
      unassign: false,
      transitions: [],
      raiseBlocker: false,
      manageDependencies: false,
    };
  }
  const leader = isTaskLeader(actor);
  return {
    edit: editableTaskFields(actor, task),
    assign: leader,
    unassign: leader && task.status === "backlog" && task.assigneeUserId !== null,
    transitions: roleTransitionTargets(actor, task),
    raiseBlocker: raiseBlockerAuthority && !isTerminalTaskStatus(task.status),
    manageDependencies: leader,
  };
}
