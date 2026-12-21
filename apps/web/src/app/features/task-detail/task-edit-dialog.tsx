import {
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_PRIORITIES,
  TASK_TITLE_MAX_LENGTH,
  type TaskDetail,
  type TaskPerson,
  type TaskPriority,
  type UpdateTaskInput,
} from "@dotteam/shared/contracts/tasks";
import { useId, useState } from "react";
import { toast } from "sonner";
import { PersonPicker } from "@/components/execution/person-picker";
import { personName, taskPriorityLabel } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useUpdateTask } from "../../api/tasks";
import { TaskCommandDialog, TOUCH_BUTTON } from "./task-command-dialog";

// UI-06 edit (`allowedActions.edit`, `B02-L2-02`): only the fields the API
// lists for this caller are shown (leaders all; the assignee the
// description). Only changed fields are sent, with the loaded version.

interface Draft {
  title: string;
  description: string;
  priority: TaskPriority;
  startDate: string;
  dueDate: string;
  reviewer: TaskPerson | null;
}

function draftOf(task: TaskDetail): Draft {
  return {
    title: task.title,
    description: task.description,
    priority: task.priority,
    startDate: task.startDate ?? "",
    dueDate: task.dueDate ?? "",
    reviewer: task.reviewer,
  };
}

function changedFields(task: TaskDetail, draft: Draft): Omit<UpdateTaskInput, "expectedVersion"> {
  const fields = task.allowedActions.edit;
  const changes: Omit<UpdateTaskInput, "expectedVersion"> = {};
  if (fields.includes("title") && draft.title.trim() !== task.title) changes.title = draft.title.trim();
  if (fields.includes("description") && draft.description !== task.description) changes.description = draft.description;
  if (fields.includes("priority") && draft.priority !== task.priority) changes.priority = draft.priority;
  if (fields.includes("startDate") && (draft.startDate || null) !== task.startDate) changes.startDate = draft.startDate || null;
  if (fields.includes("dueDate") && (draft.dueDate || null) !== task.dueDate) changes.dueDate = draft.dueDate || null;
  if (fields.includes("reviewerUserId") && (draft.reviewer?.id ?? null) !== (task.reviewer?.id ?? null)) {
    changes.reviewerUserId = draft.reviewer?.id ?? null;
  }
  return changes;
}

export function TaskEditDialog({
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
  const update = useUpdateTask();
  const [draft, setDraft] = useState<Draft>(() => draftOf(task));
  const [formError, setFormError] = useState<string | null>(null);
  const ids = { title: useId(), description: useId(), priority: useId(), start: useId(), due: useId() };
  const fields = task.allowedActions.edit;

  return (
    <TaskCommandDialog
      name="edit"
      task={task}
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(draftOf(task));
        else setFormError(null);
        onOpenChange(next);
      }}
      title="Edit task"
      submitLabel="Save changes"
      pendingLabel="Saving…"
      returnFocus={returnFocus}
      blockedReason={(current) => (current.allowedActions.edit.length > 0 ? null : "You can no longer edit this task.")}
      validate={() => {
        if (fields.includes("title") && draft.title.trim() === "") {
          setFormError("Enter a task title.");
          return false;
        }
        if (draft.startDate && draft.dueDate && draft.startDate > draft.dueDate) {
          setFormError("The due date cannot be before the start date.");
          return false;
        }
        if (Object.keys(changedFields(task, draft)).length === 0) {
          setFormError("Change at least one field.");
          return false;
        }
        setFormError(null);
        return true;
      }}
      run={async (session) => {
        await update.mutateAsync({
          taskId: session.task.id,
          idempotencyKey: session.idempotencyKey,
          input: { expectedVersion: session.task.version, ...changedFields(session.task, draft) },
        });
        toast.success("Task saved.");
      }}
    >
      {({ session, pending }) => (
        <>
          {fields.includes("title") ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.title}>Title</Label>
              <Input
                id={ids.title}
                value={draft.title}
                maxLength={TASK_TITLE_MAX_LENGTH}
                disabled={pending}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                className="h-11 md:h-9"
              />
            </div>
          ) : null}
          {fields.includes("description") ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.description}>Description</Label>
              <Textarea
                id={ids.description}
                value={draft.description}
                maxLength={TASK_DESCRIPTION_MAX_LENGTH}
                disabled={pending}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                className="min-h-28"
              />
            </div>
          ) : null}
          {fields.includes("priority") ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.priority}>Priority</Label>
              <Select
                value={String(draft.priority)}
                disabled={pending}
                onValueChange={(value) => setDraft({ ...draft, priority: Number.parseInt(value, 10) as TaskPriority })}
              >
                <SelectTrigger id={ids.priority} className="h-11 w-full md:h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TASK_PRIORITIES.map((priority) => (
                    <SelectItem key={priority} value={String(priority)}>
                      {taskPriorityLabel(priority)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {fields.includes("startDate") || fields.includes("dueDate") ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {fields.includes("startDate") ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={ids.start}>Start date</Label>
                  <Input
                    id={ids.start}
                    type="date"
                    value={draft.startDate}
                    disabled={pending}
                    onChange={(event) => setDraft({ ...draft, startDate: event.target.value })}
                    className="h-11 md:h-9"
                  />
                </div>
              ) : null}
              {fields.includes("dueDate") ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={ids.due}>Due date</Label>
                  <Input
                    id={ids.due}
                    type="date"
                    value={draft.dueDate}
                    disabled={pending}
                    onChange={(event) => setDraft({ ...draft, dueDate: event.target.value })}
                    className="h-11 md:h-9"
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          {fields.includes("reviewerUserId") ? (
            <div className="flex min-h-56 flex-col gap-2">
              <p className="text-sm text-text-secondary">
                Reviewer:{" "}
                <span className="font-medium text-foreground">
                  {draft.reviewer === null ? "No designated reviewer" : personName(draft.reviewer.name)}
                </span>
              </p>
              <PersonPicker
                projectId={session.task.projectId}
                label="Choose reviewer"
                disabled={pending}
                excludeIds={[
                  ...(session.task.assignee !== null ? [session.task.assignee.id] : []),
                  ...(draft.reviewer !== null ? [draft.reviewer.id] : []),
                ]}
                onSelect={(person) => setDraft({ ...draft, reviewer: person })}
              />
              {draft.reviewer !== null ? (
                <Button
                  type="button"
                  variant="outline"
                  className={`${TOUCH_BUTTON} self-start`}
                  disabled={pending}
                  onClick={() => setDraft({ ...draft, reviewer: null })}
                >
                  Remove reviewer
                </Button>
              ) : null}
            </div>
          ) : null}
          {formError !== null ? (
            <p role="alert" className="text-sm text-danger-text">
              {formError}
            </p>
          ) : null}
        </>
      )}
    </TaskCommandDialog>
  );
}
