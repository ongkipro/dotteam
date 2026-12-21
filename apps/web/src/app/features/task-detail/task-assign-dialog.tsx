import type { TaskDetail, TaskPerson } from "@dotteam/shared/contracts/tasks";
import { useState } from "react";
import { toast } from "sonner";
import { PersonPicker } from "@/components/execution/person-picker";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { useAssignTask } from "../../api/tasks";
import { TaskCommandDialog, TOUCH_BUTTON } from "./task-command-dialog";

// UI-06 assign (leaders, `allowedActions.assign`): one accountable assignee
// from the project people (`B02-L2-04`); Unassign only when the API offers
// it (`allowedActions.unassign`, Backlog only).

type Choice = { kind: "person"; person: TaskPerson } | { kind: "unassign" } | null;

export function TaskAssignDialog({
  task,
  open,
  onOpenChange,
  returnFocus,
}: {
  task: TaskDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
}) {
  const assign = useAssignTask();
  const [choice, setChoice] = useState<Choice>(null);
  const [choiceError, setChoiceError] = useState<string | null>(null);

  return (
    <TaskCommandDialog
      name="assign"
      task={task}
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setChoice(null);
          setChoiceError(null);
        }
        onOpenChange(next);
      }}
      title={task.assignee === null ? "Assign task" : "Reassign task"}
      description="Choose one accountable assignee from the people who can see this project."
      submitLabel={choice?.kind === "unassign" ? "Unassign" : "Assign"}
      pendingLabel="Saving…"
      returnFocus={returnFocus}
      fieldNames={["assigneeUserId"]}
      blockedReason={(current) => (current.allowedActions.assign ? null : "You can no longer assign this task.")}
      validate={() => {
        if (choice === null) {
          setChoiceError("Choose a person.");
          return false;
        }
        setChoiceError(null);
        return true;
      }}
      run={async (session) => {
        if (choice === null) return;
        await assign.mutateAsync({
          taskId: session.task.id,
          idempotencyKey: session.idempotencyKey,
          input: {
            assigneeUserId: choice.kind === "person" ? choice.person.id : null,
            expectedVersion: session.task.version,
          },
        });
        toast.success(choice.kind === "person" ? "Assignee saved." : "Task unassigned.");
      }}
    >
      {({ session, failure, pending }) => {
        const message =
          choiceError ?? (failure?.kind === "field" && failure.field === "assigneeUserId" ? failure.message : null);
        return (
          <div className="flex min-h-72 flex-col gap-3">
            <p className="text-sm text-text-secondary">
              Current assignee:{" "}
              <span className="font-medium text-foreground">
                {session.task.assignee === null ? "Nobody" : personName(session.task.assignee.name)}
              </span>
              {session.task.needsReassignment ? " (no longer an active member)" : ""}
            </p>
            <PersonPicker
              projectId={session.task.projectId}
              label="New assignee"
              disabled={pending}
              excludeIds={session.task.assignee !== null && !session.task.needsReassignment ? [session.task.assignee.id] : []}
              onSelect={(person) => {
                setChoice({ kind: "person", person });
                setChoiceError(null);
              }}
            />
            <p data-assign-choice="" className="text-sm text-text-secondary" aria-live="polite">
              {choice === null
                ? "Nobody chosen yet."
                : choice.kind === "person"
                  ? `Chosen: ${personName(choice.person.name)}`
                  : "Chosen: leave the task unassigned"}
            </p>
            {session.task.allowedActions.unassign ? (
              <Button
                type="button"
                variant="outline"
                className={`${TOUCH_BUTTON} self-start`}
                disabled={pending}
                onClick={() => {
                  setChoice({ kind: "unassign" });
                  setChoiceError(null);
                }}
              >
                Leave unassigned
              </Button>
            ) : null}
            {message !== null ? <p className="text-sm text-danger-text">{message}</p> : null}
          </div>
        );
      }}
    </TaskCommandDialog>
  );
}
