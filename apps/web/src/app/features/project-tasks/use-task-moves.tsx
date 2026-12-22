import type { TaskStatus } from "@dotteam/shared";
import type { TaskDetail, TaskListItem } from "@dotteam/shared/contracts/tasks";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { taskStatusLabel } from "@/components/execution/logic/task-labels";
import { ApiError } from "../../api/client";
import { taskQueryKeys, useTask, useTransitionTask } from "../../api/tasks";
import { commandFailureOf, type TransitionAction } from "../task-detail/task-detail-model";
import { TaskTransitionDialog } from "../task-detail/task-transition-dialog";
import { moveTarget, type MoveActor } from "./task-moves";

// One move controller per Tasks tab (`ui.project-tasks`): the "Move to" menu
// and a board drop both call `requestMove`, which reloads nothing itself
// (the menu already holds the fresh task) and either refuses with the
// reason, sends Start / Mark ready through the transition command with one
// idempotency key, or opens the task detail's `TaskTransitionDialog` for a
// gated target. A drop first reloads the task (`DropResolver`), so the
// decision always reads the current `allowedActions` and version. Nothing
// moves before the API answers; the committed task refreshes the lists.

/** The latest move outcome: a polite status, or an alert for a refusal. */
export type MoveNotice = { kind: "status" | "alert"; text: string } | null;

interface DialogState {
  task: TaskDetail;
  action: TransitionAction;
  open: boolean;
  returnFocus: HTMLElement | null;
}

interface PendingDrop {
  task: TaskListItem;
  to: TaskStatus;
  trigger: HTMLElement | null;
  startedAt: number;
}

/** Loads the dropped task fresh, then hands it to the controller (once). */
function DropResolver({
  drop,
  onLoaded,
  onFailed,
}: {
  drop: PendingDrop;
  onLoaded: (task: TaskDetail) => void;
  onFailed: (error: unknown) => void;
}) {
  const query = useTask(drop.task.id);
  const done = useRef(false);
  const fresh = query.dataUpdatedAt >= drop.startedAt || query.errorUpdatedAt >= drop.startedAt;
  useEffect(() => {
    if (done.current || query.isFetching || !fresh) return;
    done.current = true;
    if (query.data !== undefined && query.dataUpdatedAt >= drop.startedAt) onLoaded(query.data);
    else onFailed(query.error);
  }, [fresh, query.isFetching, query.data, query.dataUpdatedAt, query.error, drop.startedAt, onLoaded, onFailed]);
  return null;
}

function failureText(error: unknown): string {
  if (!(error instanceof ApiError)) return "Check your connection, then try again.";
  const failure = commandFailureOf(error);
  switch (failure.kind) {
    case "conflict":
      return "This task changed after the list loaded. The list has been refreshed; check the task, then move it again.";
    case "gate":
    case "field":
    case "form":
      return failure.message;
    case "not-found":
      return "This task is not available any more.";
  }
}

export interface TaskMoves {
  /** Applies a move to a freshly loaded task (from the "Move to" menu). */
  requestMove: (task: TaskDetail, to: TaskStatus, trigger: HTMLElement | null) => void;
  /** A board drop: reloads the task, then decides like `requestMove`. */
  dropTask: (task: TaskListItem, to: TaskStatus, trigger: HTMLElement | null) => void;
  /** Task id whose move is being loaded or sent. */
  busyTaskId: string | null;
  notice: MoveNotice;
  /** The transition dialog and the drop loader; render once. */
  element: ReactNode;
}

export function useTaskMoves({
  actor,
  projectLifecycle,
  fallbackFocus,
}: {
  actor: MoveActor;
  projectLifecycle: string | undefined;
  /** Takes focus when the control that started a move is gone. */
  fallbackFocus: () => void;
}): TaskMoves {
  const transition = useTransitionTask();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [drop, setDrop] = useState<PendingDrop | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<MoveNotice>(null);
  const dropKey = useRef(0);

  /**
   * Focus returns to the control that started the move after the list has
   * re-rendered: that control, else the moved task's own "Move to" (a moved
   * card is rendered anew in its new column), else the fallback.
   */
  function focusBack(trigger: HTMLElement | null, taskId: string) {
    requestAnimationFrame(() => {
      const target =
        trigger?.isConnected && !trigger.matches(":disabled")
          ? trigger
          : document.querySelector<HTMLElement>(`[data-move-menu="${CSS.escape(taskId)}"]`);
      if (target !== null) target.focus();
      else fallbackFocus();
    });
  }

  async function send(task: TaskDetail, to: TaskStatus, label: string) {
    setSendingId(task.id);
    setNotice({ kind: "status", text: `Moving “${task.title}” to ${taskStatusLabel(to)}…` });
    try {
      await transition.mutateAsync({
        taskId: task.id,
        idempotencyKey: crypto.randomUUID(),
        input: { to, expectedVersion: task.version },
      });
      setNotice({ kind: "status", text: `Moved “${task.title}” to ${taskStatusLabel(to)}.` });
      toast.success(`${label}: saved.`);
    } catch (error) {
      if (error instanceof ApiError && commandFailureOf(error).kind !== "form") {
        // A conflict, a gate or a vanished task: show the current state.
        void queryClient.invalidateQueries({ queryKey: taskQueryKeys.projectLists(task.projectId) });
        void queryClient.invalidateQueries({ queryKey: taskQueryKeys.detail(task.id) });
      }
      setNotice({
        kind: "alert",
        text: `“${task.title}” was not moved to ${taskStatusLabel(to)}. ${failureText(error)}`,
      });
    } finally {
      setSendingId(null);
    }
  }

  function requestMove(task: TaskDetail, to: TaskStatus, trigger: HTMLElement | null) {
    if (to === task.status) return;
    const target = moveTarget(task, to, actor, projectLifecycle);
    if (target.kind === "disabled") {
      setNotice({ kind: "alert", text: `“${task.title}” cannot move to ${taskStatusLabel(to)}. ${target.reason}` });
      return;
    }
    if (target.kind === "direct") {
      void send(task, to, target.action.label).then(() => focusBack(trigger, task.id));
      return;
    }
    setNotice(null);
    setDialog({ task, action: target.action, open: true, returnFocus: trigger });
  }

  function dropTask(task: TaskListItem, to: TaskStatus, trigger: HTMLElement | null) {
    if (to === task.status || drop !== null || sendingId !== null) return;
    dropKey.current += 1;
    setNotice({ kind: "status", text: `Checking “${task.title}”…` });
    setDrop({ task, to, trigger, startedAt: Date.now() });
  }

  const element = (
    <>
      {drop !== null ? (
        <DropResolver
          key={dropKey.current}
          drop={drop}
          onLoaded={(fresh) => {
            setDrop(null);
            setNotice(null);
            requestMove(fresh, drop.to, drop.trigger);
          }}
          onFailed={(error) => {
            setDrop(null);
            setNotice({
              kind: "alert",
              text: `“${drop.task.title}” was not moved to ${taskStatusLabel(drop.to)}. ${failureText(error)}`,
            });
          }}
        />
      ) : null}
      {dialog !== null ? (
        <TaskTransitionDialog
          key={`${dialog.task.id}:${dialog.action.to}`}
          task={dialog.task}
          action={dialog.action}
          open={dialog.open}
          onOpenChange={(open) => setDialog((current) => (current === null ? null : { ...current, open }))}
          returnFocus={() => focusBack(dialog.returnFocus, dialog.task.id)}
        />
      ) : null}
    </>
  );

  return {
    requestMove,
    dropTask,
    busyTaskId: drop?.task.id ?? sendingId,
    notice,
    element,
  };
}
