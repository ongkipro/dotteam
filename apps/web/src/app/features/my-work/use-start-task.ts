import type { MyWorkItem } from "@dotteam/shared/contracts/inbox";
import { useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { useTransitionTask } from "../../api/tasks";

// The My Work Start quick action (`ui.my-work`, TASK-071): Ready → In
// progress through the task transition hook. One Idempotency-Key per task
// version, reused when the same Start is retried, so a retry after a lost
// answer never moves the task twice. Nothing changes on screen until the API
// confirms. A success reaches My Work through `useRefreshOnWrites`; a refusal
// (the task moved on) refreshes it through `onRefused`.

export const START_CHANGED_MESSAGE = "This task changed since the list loaded. My Work is refreshed.";
export const START_FAILED_MESSAGE = "Start did not complete. Check your connection, then try again.";

// Answers meaning "the task or its assignment moved on": the server refused
// this Start (FORBIDDEN after a reassignment is checked before the version), so
// the spent key is dropped and My Work refreshes. Anything else (no answer, a
// server failure) keeps the key so a retry repeats the same request.
const START_REFUSED_CODES: ReadonlySet<string> = new Set([
  "VERSION_CONFLICT",
  "TRANSITION_REJECTED",
  "NOT_FOUND",
  "FORBIDDEN",
  "IDEMPOTENCY_CONFLICT",
]);

export function startFailureMessage(error: unknown): string {
  return error instanceof ApiError && START_REFUSED_CODES.has(error.code) ? START_CHANGED_MESSAGE : START_FAILED_MESSAGE;
}

export function useStartTask({ onRefused }: { onRefused: () => Promise<unknown> }) {
  const transition = useTransitionTask();
  const keys = useRef(new Map<string, string>());
  const [pendingTaskId, setPendingTaskId] = useState<string | null>(null);
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(new Map());

  async function start(item: MyWorkItem): Promise<boolean> {
    const attempt = `${item.id}:${item.version}`;
    let idempotencyKey = keys.current.get(attempt);
    if (idempotencyKey === undefined) {
      idempotencyKey = crypto.randomUUID();
      keys.current.set(attempt, idempotencyKey);
    }
    setPendingTaskId(item.id);
    setFailures((current) => {
      const next = new Map(current);
      next.delete(item.id);
      return next;
    });
    try {
      await transition.mutateAsync({
        taskId: item.id,
        idempotencyKey,
        input: { to: "in_progress", expectedVersion: item.version },
      });
      keys.current.delete(attempt);
      return true;
    } catch (error) {
      const message = startFailureMessage(error);
      setFailures((current) => new Map(current).set(item.id, message));
      if (message === START_CHANGED_MESSAGE) {
        keys.current.delete(attempt);
        await onRefused();
      }
      return false;
    } finally {
      setPendingTaskId(null);
    }
  }

  return { start, pendingTaskId, failures };
}
