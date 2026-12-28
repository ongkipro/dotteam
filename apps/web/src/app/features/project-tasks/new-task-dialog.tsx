import {
  createTaskRequestSchema,
  TASK_DEFAULT_PRIORITY,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_PRIORITIES,
  TASK_PROJECT_CLOSED_REASON,
  TASK_TITLE_MAX_LENGTH,
  type CreateTaskInput,
  type TaskPerson,
  type TaskPriority,
} from "@dotteam/shared/contracts/tasks";
import { Plus, X } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { personName, taskPriorityLabel } from "@/components/execution/logic/task-labels";
import { PersonPicker } from "@/components/execution/person-picker";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "../../api/client";
import { useCreateTask } from "../../api/tasks";
import { shortcutDialogProps, type FormShortcut } from "../shell/form-shortcut";

// "New task" (`ui.project-tasks`, `B02-L2-01`, `B02-L2-02`): anyone who sees
// the project adds an unassigned P2 Backlog task with title and description;
// a leader (Director, CTO, owner) also sets priority, dates, assignee and
// reviewer from the project people. One Idempotency-Key per opened form,
// reused by every retry of that form; `422` field errors show at their
// fields, a `409` explains the earlier submission with a recovery, and the
// entries are kept on every failure. The API decides again. The fields and
// their checks also serve the task made from a message (TASK-116).

/** One key per opened form; the Worker accepts `[A-Za-z0-9._:-]{1,128}`. */
function newIdempotencyKey(): string {
  return `web-task-create:${crypto.randomUUID()}`;
}

export interface TaskFormValues {
  title: string;
  description: string;
  priority: TaskPriority;
  startDate: string;
  dueDate: string;
  assignee: TaskPerson | null;
  reviewer: TaskPerson | null;
}

export function emptyTaskForm(): TaskFormValues {
  return {
    title: "",
    description: "",
    priority: TASK_DEFAULT_PRIORITY,
    startDate: "",
    dueDate: "",
    assignee: null,
    reviewer: null,
  };
}

type FieldName = "title" | "description" | "priority" | "startDate" | "dueDate" | "assigneeUserId" | "reviewerUserId";
export type TaskFieldErrors = Partial<Record<FieldName, string>>;

const FIELD_NAMES: readonly FieldName[] = [
  "title",
  "description",
  "priority",
  "startDate",
  "dueDate",
  "assigneeUserId",
  "reviewerUserId",
];

function isFieldName(value: string): value is FieldName {
  return (FIELD_NAMES as readonly string[]).includes(value);
}

/** The request a member may send: leader fields only for a leader, empty values left out. */
export function toCreateInput(values: TaskFormValues, leader: boolean): CreateTaskInput {
  const description = values.description.trim() === "" ? undefined : values.description;
  if (!leader) {
    return { title: values.title, ...(description !== undefined ? { description } : {}) };
  }
  return {
    title: values.title,
    ...(description !== undefined ? { description } : {}),
    priority: values.priority,
    ...(values.startDate !== "" ? { startDate: values.startDate } : {}),
    ...(values.dueDate !== "" ? { dueDate: values.dueDate } : {}),
    ...(values.assignee !== null ? { assigneeUserId: values.assignee.id } : {}),
    ...(values.reviewer !== null ? { reviewerUserId: values.reviewer.id } : {}),
  };
}

export function splitFieldErrors(errors: Record<string, readonly string[] | undefined>): { fields: TaskFieldErrors; form: string[] } {
  const fields: TaskFieldErrors = {};
  const form: string[] = [];
  for (const [field, messages] of Object.entries(errors)) {
    const message = messages?.[0];
    if (message === undefined) continue;
    if (isFieldName(field) && fields[field] === undefined) fields[field] = message;
    else form.push(message);
  }
  return { fields, form };
}

/** Local check with the shared request schema, so the form and the API agree. */
export function localErrors(input: CreateTaskInput): TaskFieldErrors {
  const result = createTaskRequestSchema.safeParse(input);
  if (result.success) return {};
  const byField: Record<string, string[]> = {};
  for (const issue of result.error.issues) {
    const field = String(issue.path[0] ?? "form");
    (byField[field] ??= []).push(issue.message);
  }
  return splitFieldErrors(byField).fields;
}

/** The errors that are left after an edit: none about a field that just changed. */
export function errorsAfterEdit(errors: TaskFieldErrors, patch: Partial<TaskFormValues>): TaskFieldErrors {
  const next = { ...errors };
  for (const key of Object.keys(patch)) {
    if (key === "assignee") delete next.assigneeUserId;
    else if (key === "reviewer") delete next.reviewerUserId;
    else if (isFieldName(key)) delete next[key];
  }
  return next;
}

type FormAlert =
  | { kind: "conflict" }
  | { kind: "forbidden" }
  | { kind: "closed" }
  | { kind: "not-found" }
  | { kind: "message"; title: string; text: string };

function formAlertFor(error: unknown): FormAlert {
  if (!(error instanceof ApiError)) {
    return { kind: "message", title: "The task was not created.", text: "Check your connection, then try again. Your entries are kept." };
  }
  if (error.reason === TASK_PROJECT_CLOSED_REASON) return { kind: "closed" };
  switch (error.code) {
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "conflict" };
    case "FORBIDDEN":
      return { kind: "forbidden" };
    case "NOT_FOUND":
      return { kind: "not-found" };
    case "VALIDATION_FAILED":
      return { kind: "message", title: "Check the form.", text: error.message };
    default:
      return { kind: "message", title: "The task was not created.", text: "Try again. Your entries are kept." };
  }
}

function FormAlertView({ alert, onNewSubmission }: { alert: FormAlert; onNewSubmission: () => void }) {
  switch (alert.kind) {
    case "conflict":
      return (
        <Alert variant="destructive" data-create-task-alert="conflict">
          <AlertTitle>This form was already submitted.</AlertTitle>
          <AlertDescription>
            <p>It was sent earlier with different details, so the task may already exist. Check the task list before you submit again.</p>
            <Button type="button" variant="outline" size="sm" className="mt-1 h-11 md:h-8" onClick={onNewSubmission}>
              Submit as a new task
            </Button>
          </AlertDescription>
        </Alert>
      );
    case "forbidden":
      return (
        <Alert variant="destructive" data-create-task-alert="forbidden">
          <AlertTitle>You cannot create this task.</AlertTitle>
          <AlertDescription>
            <p>Only a Director, a CTO or the owner can set priority, dates, assignee or reviewer. Your role may have changed; your entries are kept.</p>
          </AlertDescription>
        </Alert>
      );
    case "closed":
      return (
        <Alert variant="destructive" data-create-task-alert="closed">
          <AlertTitle>The project is closed.</AlertTitle>
          <AlertDescription>
            <p>Tasks cannot be added to a completed or canceled project.</p>
          </AlertDescription>
        </Alert>
      );
    case "not-found":
      return (
        <Alert variant="destructive" data-create-task-alert="not-found">
          <AlertTitle>This project is not available.</AlertTitle>
          <AlertDescription>
            <p>It may not exist, or you may no longer have access to it.</p>
          </AlertDescription>
        </Alert>
      );
    case "message":
      return (
        <Alert variant="destructive" data-create-task-alert="message">
          <AlertTitle>{alert.title}</AlertTitle>
          <AlertDescription>
            <p>{alert.text}</p>
          </AlertDescription>
        </Alert>
      );
  }
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message === undefined ? null : (
    <p id={id} className="text-sm text-danger-text">
      {message}
    </p>
  );
}

/** A chosen person with a way to clear the choice. */
function ChosenPerson({
  label,
  person,
  disabled,
  onClear,
}: {
  label: string;
  person: TaskPerson | null;
  disabled: boolean;
  onClear: () => void;
}) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-2 text-sm md:min-h-8" aria-live="polite">
      {person === null ? (
        <span className="text-text-secondary">{label}: nobody chosen.</span>
      ) : (
        <>
          <span className="text-text-secondary">
            {label}: <span className="font-medium text-foreground">{personName(person.name)}</span>
          </span>
          <Button type="button" variant="ghost" size="sm" className="h-11 md:h-8" disabled={disabled} onClick={onClear}>
            <X aria-hidden="true" />
            Clear<span className="sr-only"> {label.toLowerCase()}</span>
          </Button>
        </>
      )}
    </div>
  );
}

function LeaderFields({
  projectId,
  values,
  errors,
  pending,
  onChange,
}: {
  projectId: string | null;
  values: TaskFormValues;
  errors: TaskFieldErrors;
  pending: boolean;
  onChange: (patch: Partial<TaskFormValues>) => void;
}) {
  const priorityId = useId();
  const startId = useId();
  const dueId = useId();
  const errorId = useId();
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={priorityId}>Priority</Label>
        <Select
          value={`${values.priority}`}
          disabled={pending}
          onValueChange={(value) => {
            const priority = TASK_PRIORITIES.find((candidate) => `${candidate}` === value);
            if (priority !== undefined) onChange({ priority });
          }}
        >
          <SelectTrigger id={priorityId} className="h-11 w-full md:h-9" aria-invalid={errors.priority ? true : undefined}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TASK_PRIORITIES.map((priority) => (
              <SelectItem key={priority} value={`${priority}`}>
                {taskPriorityLabel(priority)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldError id={`${errorId}-priority`} message={errors.priority} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={startId}>Start date (optional)</Label>
          <Input
            id={startId}
            type="date"
            value={values.startDate}
            disabled={pending}
            aria-invalid={errors.startDate ? true : undefined}
            aria-describedby={errors.startDate ? `${errorId}-start` : undefined}
            onChange={(event) => onChange({ startDate: event.target.value })}
            className="h-11 md:h-9"
          />
          <FieldError id={`${errorId}-start`} message={errors.startDate} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={dueId}>Due date (optional)</Label>
          <Input
            id={dueId}
            type="date"
            value={values.dueDate}
            disabled={pending}
            aria-invalid={errors.dueDate ? true : undefined}
            aria-describedby={errors.dueDate ? `${errorId}-due` : undefined}
            onChange={(event) => onChange({ dueDate: event.target.value })}
            className="h-11 md:h-9"
          />
          <FieldError id={`${errorId}-due`} message={errors.dueDate} />
        </div>
      </div>
      {projectId === null ? (
        <p className="text-sm text-text-secondary">Choose a project to set an assignee and a reviewer.</p>
      ) : (
        <>
          <div data-create-task-field="assignee" className="flex flex-col gap-1">
            <PersonPicker
              key={projectId}
              projectId={projectId}
              label="Assignee (optional)"
              disabled={pending}
              excludeIds={[values.assignee?.id, values.reviewer?.id].filter((id): id is string => id !== undefined)}
              onSelect={(assignee) => onChange({ assignee })}
            />
            <ChosenPerson label="Assignee" person={values.assignee} disabled={pending} onClear={() => onChange({ assignee: null })} />
            <FieldError id={`${errorId}-assignee`} message={errors.assigneeUserId} />
          </div>
          <div data-create-task-field="reviewer" className="flex flex-col gap-1">
            <PersonPicker
              key={projectId}
              projectId={projectId}
              label="Reviewer (optional)"
              disabled={pending}
              excludeIds={[values.assignee?.id, values.reviewer?.id].filter((id): id is string => id !== undefined)}
              onSelect={(reviewer) => onChange({ reviewer })}
            />
            <ChosenPerson label="Reviewer" person={values.reviewer} disabled={pending} onClear={() => onChange({ reviewer: null })} />
            <FieldError id={`${errorId}-reviewer`} message={errors.reviewerUserId} />
          </div>
        </>
      )}
    </>
  );
}

/** The fields of a new task. Everyone sets title and description, a leader the rest too. */
export function TaskFields({
  projectId,
  leader,
  values,
  errors,
  pending,
  onChange,
}: {
  /** `null` before a project is chosen: only then nobody can be picked. */
  projectId: string | null;
  leader: boolean;
  values: TaskFormValues;
  errors: TaskFieldErrors;
  pending: boolean;
  onChange: (patch: Partial<TaskFormValues>) => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const errorId = useId();
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={titleId}>Title</Label>
        <Input
          id={titleId}
          value={values.title}
          maxLength={TASK_TITLE_MAX_LENGTH}
          disabled={pending}
          autoComplete="off"
          aria-invalid={errors.title ? true : undefined}
          aria-describedby={errors.title ? `${errorId}-title` : undefined}
          onChange={(event) => onChange({ title: event.target.value })}
          className="h-11 md:h-9"
        />
        <FieldError id={`${errorId}-title`} message={errors.title} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={descriptionId}>Description (optional)</Label>
        <Textarea
          id={descriptionId}
          value={values.description}
          maxLength={TASK_DESCRIPTION_MAX_LENGTH}
          disabled={pending}
          aria-invalid={errors.description ? true : undefined}
          aria-describedby={errors.description ? `${errorId}-description` : undefined}
          onChange={(event) => onChange({ description: event.target.value })}
          className="min-h-24"
        />
        <FieldError id={`${errorId}-description`} message={errors.description} />
      </div>
      {leader ? (
        <LeaderFields projectId={projectId} values={values} errors={errors} pending={pending} onChange={onChange} />
      ) : null}
    </>
  );
}

export function NewTaskDialog({
  projectId,
  leader,
  disabledReason,
  onCreated,
  shortcut,
}: {
  projectId: string;
  /** Director, CTO or owner (the role `/api/v1/me` reports, read by the shared `isLeader`). */
  leader: boolean;
  /** Why no task can be added now (a closed project); the button is disabled with it. */
  disabledReason: string | null;
  onCreated: (title: string) => void;
  shortcut?: FormShortcut;
}) {
  const createTask = useCreateTask();
  const [open, setOpen] = useState(shortcut !== undefined);
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  // Kept while the dialog is closed, so an accidental close loses no entries.
  const [values, setValues] = useState<TaskFormValues>(emptyTaskForm);
  const [errors, setErrors] = useState<TaskFieldErrors>({});
  const [alert, setAlert] = useState<FormAlert | null>(null);
  const reasonId = useId();
  const pending = createTask.isPending;

  function changeOpen(next: boolean) {
    if (!next && pending) return;
    if (next) {
      // A newly opened form is a new submission.
      setIdempotencyKey(newIdempotencyKey());
      setAlert(null);
    }
    setOpen(next);
    if (!next) shortcut?.onClose(false);
  }

  function change(patch: Partial<TaskFormValues>) {
    setValues((current) => ({ ...current, ...patch }));
    setErrors((current) => errorsAfterEdit(current, patch));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const input = toCreateInput(values, leader);
    const local = localErrors(input);
    setErrors(local);
    if (Object.keys(local).length > 0) {
      focusFirstError(event.currentTarget);
      return;
    }
    setAlert(null);
    try {
      const response = await createTask.mutateAsync({ projectId, input, idempotencyKey });
      setOpen(false);
      shortcut?.onClose(false);
      setValues(emptyTaskForm());
      setErrors({});
      toast.success(`Task created: ${response.task.title}`);
      onCreated(response.task.title);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      if (error instanceof ApiError && error.code === "VALIDATION_FAILED" && error.reason !== TASK_PROJECT_CLOSED_REASON) {
        const { fields, form } = splitFieldErrors(error.fieldErrors);
        setErrors(fields);
        if (form.length > 0 || Object.keys(fields).length === 0) {
          setAlert({ kind: "message", title: "Check the form.", text: form[0] ?? error.message });
        }
        return;
      }
      setAlert(formAlertFor(error));
    }
  }

  const disabled = disabledReason !== null;
  const describedBy = disabled ? reasonId : undefined;

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {shortcut === undefined ? (
        <div className="flex flex-col items-start gap-1">
          <DialogTrigger asChild>
            <Button type="button" className="h-11 md:h-9" disabled={disabled} aria-describedby={describedBy}>
              <Plus aria-hidden="true" />
              New task
            </Button>
          </DialogTrigger>
          {disabled ? (
            <p id={reasonId} className="text-sm text-text-secondary">
              {disabledReason}
            </p>
          ) : null}
        </div>
      ) : null}
      <DialogContent
        showCloseButton={false}
        data-create-task=""
        {...(shortcut && shortcutDialogProps(shortcut))}
        className="top-0 left-0 flex h-dvh max-h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 sm:max-w-none md:top-[50%] md:left-[50%] md:h-auto md:max-h-[calc(100dvh-4rem)] md:max-w-lg md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-lg md:border"
      >
        <DialogHeader className="border-b border-border px-4 py-4 text-start md:px-6">
          <DialogTitle className="text-lg leading-6">New task</DialogTitle>
          <DialogDescription className="text-text-secondary">
            {leader
              ? "The task starts in Backlog. Set an assignee now or later."
              : "The task starts in Backlog, unassigned. A Director, a CTO or the owner triages it."}
          </DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(event) => void submit(event)} aria-busy={pending} className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 md:px-6">
            {alert ? (
              <FormAlertView
                alert={alert}
                onNewSubmission={() => {
                  setIdempotencyKey(newIdempotencyKey());
                  setAlert(null);
                }}
              />
            ) : null}
            <TaskFields projectId={projectId} leader={leader} values={values} errors={errors} pending={pending} onChange={change} />
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-border px-4 py-3 sm:flex-row sm:justify-end md:px-6">
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={pending} className="h-11 md:h-9">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending} className="h-11 md:h-9">
              {pending ? "Creating…" : "Create task"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Moves focus to the first invalid field after a refused local check. */
export function focusFirstError(form: HTMLFormElement) {
  requestAnimationFrame(() => form.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
}
