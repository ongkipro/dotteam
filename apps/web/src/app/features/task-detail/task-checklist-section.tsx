import {
  TASK_CHECKLIST_LABEL_MAX_LENGTH,
  type TaskChecklistItem,
  type TaskDetail,
} from "@dotteam/shared/contracts/tasks";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ApiError } from "../../api/client";
import { useCreateChecklistItem, useTask, useUpdateChecklistItem } from "../../api/tasks";
import { TaskCommandDialog, TOUCH_BUTTON } from "./task-command-dialog";
import { commandFailureOf, describeTaskChanges, type TaskItemRights } from "./task-detail-model";

// UI-06 checklist (`ui.task-detail`, `B02-L2-07`): required items are the
// acceptance criteria. The assignee or a leader ticks an item; the box
// changes only after the API confirmed (no optimistic tick). Leaders add
// items through a dialog. Its `h3` sits under the Description `h2`: both are
// the task's scope (TASK-091 groups the detail into at most eight blocks).

export function TaskChecklistSection({
  task,
  rights,
  focusFallback,
}: {
  task: TaskDetail;
  rights: TaskItemRights;
  focusFallback: () => void;
}) {
  const update = useUpdateChecklistItem();
  const taskQuery = useTask(task.id);
  const [pendingItem, setPendingItem] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const completed = task.checklist.filter((item) => item.completedAt !== null).length;

  async function toggle(item: TaskChecklistItem, next: boolean) {
    if (pendingItem !== null) return;
    setPendingItem(item.id);
    setMessage(null);
    try {
      await update.mutateAsync({
        taskId: task.id,
        itemId: item.id,
        // One key per toggle; a toggle is not retried with the same payload.
        idempotencyKey: crypto.randomUUID(),
        input: { expectedVersion: item.version, completed: next },
      });
    } catch (error) {
      const failure = commandFailureOf(error as ApiError);
      if (failure.kind === "conflict") {
        const fresh = (await taskQuery.refetch()).data;
        const changes = fresh === undefined ? [] : describeTaskChanges(task, fresh);
        setMessage(
          `This checklist changed after it was loaded and has been reloaded${
            changes.length > 0 ? ` (${changes.map((change) => change.label).join(", ")} changed)` : ""
          }. Check it, then try again.`,
        );
      } else {
        setMessage(failure.kind === "not-found" ? "This task is not available any more." : failure.message);
      }
    } finally {
      setPendingItem(null);
    }
  }

  return (
    <section aria-labelledby={`${task.id}-checklist`} data-task-section="checklist" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${task.id}-checklist`} className="text-base font-semibold text-foreground">
          Checklist{" "}
          {task.checklist.length > 0 ? (
            <span className="text-sm font-normal text-text-secondary">
              {completed} of {task.checklist.length} done
            </span>
          ) : null}
        </h3>
        {rights.addChecklistItem ? (
          <Button ref={addButton} type="button" variant="outline" className={TOUCH_BUTTON} onClick={() => setAdding(true)}>
            Add item
          </Button>
        ) : null}
      </div>
      {task.checklist.length === 0 ? (
        <p className="text-sm text-text-secondary">No checklist items.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {task.checklist.map((item) => (
            <ChecklistRow
              key={item.id}
              item={item}
              canToggle={rights.toggleChecklist}
              pending={pendingItem === item.id}
              disabled={pendingItem !== null}
              onToggle={(next) => void toggle(item, next)}
            />
          ))}
        </ul>
      )}
      {message !== null ? (
        <p role="alert" className="text-sm text-danger-text">
          {message}
        </p>
      ) : null}
      {rights.addChecklistItem ? (
        <AddChecklistItemDialog
          task={task}
          open={adding}
          onOpenChange={setAdding}
          returnFocus={() => (addButton.current?.isConnected ? addButton.current.focus() : focusFallback())}
        />
      ) : null}
    </section>
  );
}

function ChecklistRow({
  item,
  canToggle,
  pending,
  disabled,
  onToggle,
}: {
  item: TaskChecklistItem;
  canToggle: boolean;
  pending: boolean;
  disabled: boolean;
  onToggle: (next: boolean) => void;
}) {
  const id = useId();
  const done = item.completedAt !== null;
  return (
    <li data-checklist-item={item.id} data-checklist-done={done ? "" : undefined} className="flex min-h-11 items-start gap-3 py-1.5 md:min-h-9">
      {canToggle ? (
        <Checkbox
          id={id}
          checked={done}
          disabled={disabled}
          aria-busy={pending || undefined}
          onCheckedChange={(next) => onToggle(next === true)}
          // 24 px below 768 px: the WCAG 2.5.8 target floor next to the 44 px row controls.
          className="size-6 md:mt-0.5 md:size-4"
        />
      ) : (
        <span aria-hidden="true" className="mt-1 text-sm text-text-muted">
          {done ? "✓" : "○"}
        </span>
      )}
      <div className="flex min-w-0 flex-col text-sm">
        <label htmlFor={canToggle ? id : undefined} className="text-foreground [overflow-wrap:anywhere]">
          {item.label}
          {canToggle ? null : <span className="sr-only">{done ? " (done)" : " (not done)"}</span>}
        </label>
        <span className="text-xs text-text-secondary">
          {item.required ? "Required" : "Optional"}
          {item.completedBy !== null && done ? ` · Done by ${personName(item.completedBy.name)}` : ""}
          {pending ? " · Saving…" : ""}
        </span>
      </div>
    </li>
  );
}

function AddChecklistItemDialog({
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
  const create = useCreateChecklistItem();
  const [label, setLabel] = useState("");
  const [required, setRequired] = useState(true);
  const [labelError, setLabelError] = useState<string | null>(null);
  const labelId = useId();
  const requiredId = useId();
  const errorId = useId();

  return (
    <TaskCommandDialog
      name="add-checklist-item"
      task={task}
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setLabel("");
          setRequired(true);
          setLabelError(null);
        }
        onOpenChange(next);
      }}
      title="Add checklist item"
      description="A required item is an acceptance criterion: the task cannot be accepted until it is done."
      submitLabel="Add item"
      pendingLabel="Adding…"
      returnFocus={returnFocus}
      fieldNames={["label"]}
      validate={() => {
        if (label.trim() === "") {
          setLabelError("Enter a checklist item.");
          return false;
        }
        setLabelError(null);
        return true;
      }}
      run={async (session) => {
        await create.mutateAsync({
          taskId: session.task.id,
          idempotencyKey: session.idempotencyKey,
          input: { label: label.trim(), required },
        });
        toast.success("Checklist item added.");
      }}
    >
      {({ failure, pending }) => {
        const message = labelError ?? (failure?.kind === "field" && failure.field === "label" ? failure.message : null);
        return (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={labelId}>Item</Label>
              <Input
                id={labelId}
                value={label}
                maxLength={TASK_CHECKLIST_LABEL_MAX_LENGTH}
                disabled={pending}
                aria-invalid={message !== null ? true : undefined}
                aria-describedby={message !== null ? errorId : undefined}
                onChange={(event) => {
                  setLabel(event.target.value);
                  if (labelError !== null) setLabelError(null);
                }}
                className="h-11 md:h-9"
              />
              {message !== null ? (
                <p id={errorId} className="text-sm text-danger-text">
                  {message}
                </p>
              ) : null}
            </div>
            <div className="flex min-h-11 items-center gap-3 md:min-h-9">
              <Checkbox
                id={requiredId}
                checked={required}
                disabled={pending}
                onCheckedChange={(next) => setRequired(next === true)}
                className="size-6 md:size-4"
              />
              <Label htmlFor={requiredId}>Required (acceptance criterion)</Label>
            </div>
          </>
        );
      }}
    </TaskCommandDialog>
  );
}
