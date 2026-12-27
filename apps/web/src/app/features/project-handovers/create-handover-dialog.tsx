import {
  createHandoverRequestSchema,
  HANDOVER_REJECTION_REASONS,
  HANDOVER_TASKS_MAX,
  HANDOVER_TEXT_MAX_LENGTH,
  HANDOVER_TITLE_MAX_LENGTH,
  type CreateHandoverInput,
  type HandoverDetail,
} from "@dotteam/shared/contracts/handovers";
import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { Plus } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { taskStatusLabel } from "@/components/execution/logic/task-labels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  RESPONSIVE_DIALOG_FRAME,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "@/components/ui/responsive-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "../../api/client";
import { useCreateHandover } from "../../api/handovers";
import { useProjectTasks } from "../../api/tasks";

// "New handover" (`ui.project-handovers`, TASK-090, `B03-L2-08`): any
// member who sees the project drafts a handover between two participating
// teams with deliverables, acceptance criteria, pending items and linked
// tasks. The draft stays in the sending team's custody until a receiving
// leader acknowledges it after an offer. One Idempotency-Key per opened
// form, reused on every retry; `422` field errors show at their fields and
// the entries are kept on every failure. The API decides again.

/** One key per opened form; the Worker accepts `[A-Za-z0-9._:-]{1,128}`. */
function newIdempotencyKey(): string {
  return `web-handover-create:${crypto.randomUUID()}`;
}

interface FormValues {
  title: string;
  sendingTeamId: string;
  receivingTeamId: string;
  deliverables: string;
  acceptanceCriteria: string;
  pendingItems: string;
  taskIds: string[];
}

const FIELD_NAMES = [
  "title",
  "sendingTeamId",
  "receivingTeamId",
  "deliverables",
  "acceptanceCriteria",
  "pendingItems",
  "taskIds",
] as const;
type FieldName = (typeof FIELD_NAMES)[number];
type FieldErrors = Partial<Record<FieldName, string>>;

function isFieldName(value: string): value is FieldName {
  return (FIELD_NAMES as readonly string[]).includes(value);
}

function emptyForm(): FormValues {
  return {
    title: "",
    sendingTeamId: "",
    receivingTeamId: "",
    deliverables: "",
    acceptanceCriteria: "",
    pendingItems: "",
    taskIds: [],
  };
}

function toInput(values: FormValues): CreateHandoverInput {
  return {
    title: values.title,
    sendingTeamId: values.sendingTeamId,
    receivingTeamId: values.receivingTeamId,
    deliverables: values.deliverables,
    acceptanceCriteria: values.acceptanceCriteria,
    pendingItems: values.pendingItems,
    taskIds: values.taskIds,
  };
}

function fieldErrorsOf(errors: Record<string, readonly string[] | undefined>): { fields: FieldErrors; form: string[] } {
  const fields: FieldErrors = {};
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
function localErrors(input: CreateHandoverInput): FieldErrors {
  const result = createHandoverRequestSchema.safeParse(input);
  if (result.success) return {};
  const byField: Record<string, string[]> = {};
  for (const issue of result.error.issues) {
    const field = String(issue.path[0] ?? "form");
    (byField[field] ??= []).push(issue.message === "Choose a value." ? "Choose a team." : issue.message);
  }
  return fieldErrorsOf(byField).fields;
}

type FormAlert = { title: string; text: string };

function formAlertFor(error: unknown): FormAlert {
  if (!(error instanceof ApiError)) {
    return { title: "The handover was not created.", text: "Check your connection, then try again. Your entries are kept." };
  }
  if (error.reason === HANDOVER_REJECTION_REASONS.projectClosed) {
    return { title: "The project is closed.", text: "Handovers cannot be drafted in a completed or canceled project." };
  }
  if (error.reason === HANDOVER_REJECTION_REASONS.teamNotParticipating) {
    return { title: "Check the teams.", text: "Both teams must participate in this project. Reload the page to see its teams." };
  }
  switch (error.code) {
    case "IDEMPOTENCY_CONFLICT":
    case "VERSION_CONFLICT":
      return {
        title: "This form was already submitted.",
        text: "It was sent earlier with different details, so the handover may already exist. Close this form and check the list.",
      };
    case "FORBIDDEN":
      return { title: "You cannot create this handover.", text: "Your access may have changed; your entries are kept." };
    case "NOT_FOUND":
      return { title: "This project is not available.", text: "It may not exist, or you may no longer have access to it." };
    case "VALIDATION_FAILED":
      return { title: "Check the form.", text: error.message };
    default:
      return { title: "The handover was not created.", text: "Try again. Your entries are kept." };
  }
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message === undefined ? null : (
    <p id={id} className="text-sm text-danger-text">
      {message}
    </p>
  );
}

function TeamSelect({
  label,
  value,
  teams,
  excludeId,
  error,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  teams: ProjectDetail["teams"];
  excludeId: string;
  error: string | undefined;
  disabled: boolean;
  onChange: (teamId: string) => void;
}) {
  const id = useId();
  const errorId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value === "" ? undefined : value} disabled={disabled} onValueChange={onChange}>
        <SelectTrigger
          id={id}
          className="w-full"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
        >
          <SelectValue placeholder="Choose a team" />
        </SelectTrigger>
        <SelectContent>
          {teams
            .filter((team) => team.id !== excludeId)
            .map((team) => (
              <SelectItem key={team.id} value={team.id}>
                {team.name}
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
      <FieldError id={errorId} message={error} />
    </div>
  );
}

function TextField({
  label,
  value,
  error,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const errorId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        value={value}
        maxLength={HANDOVER_TEXT_MAX_LENGTH}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldError id={errorId} message={error} />
    </div>
  );
}

/** Linked tasks from the project's task list (first page), at most `HANDOVER_TASKS_MAX`. */
function TaskChoices({
  projectId,
  selected,
  error,
  disabled,
  onChange,
}: {
  projectId: string;
  selected: readonly string[];
  error: string | undefined;
  disabled: boolean;
  onChange: (taskIds: string[]) => void;
}) {
  const legendId = useId();
  const errorId = useId();
  const tasks = useProjectTasks(projectId, {});
  const items = (tasks.data?.pages[0]?.items ?? []).filter((task) => task.status !== "canceled");
  let content;
  if (tasks.isPending) {
    content = <p className="text-sm text-text-secondary">Loading tasks…</p>;
  } else if (tasks.isError) {
    content = <p className="text-sm text-text-secondary">Tasks could not be loaded. You can link none now.</p>;
  } else if (items.length === 0) {
    content = <p className="text-sm text-text-secondary">This project has no tasks to link.</p>;
  } else {
    content = (
      <ul className="flex max-h-48 flex-col overflow-y-auto rounded-md border border-border">
        {items.map((task) => {
          const checked = selected.includes(task.id);
          const boxId = `${legendId}-${task.id}`;
          return (
            <li key={task.id} className="flex min-h-11 items-center gap-3 border-b border-border px-3 last:border-b-0 md:min-h-9">
              <Checkbox
                id={boxId}
                checked={checked}
                disabled={disabled || (!checked && selected.length >= HANDOVER_TASKS_MAX)}
                onCheckedChange={(next) =>
                  onChange(next === true ? [...selected, task.id] : selected.filter((taskId) => taskId !== task.id))
                }
              />
              <Label htmlFor={boxId} className="min-w-0 flex-1 py-2 font-normal [overflow-wrap:anywhere]">
                {task.title}
                <span className="text-text-secondary"> · {taskStatusLabel(task.status)}</span>
              </Label>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <fieldset aria-describedby={error ? errorId : undefined} className="flex flex-col gap-1.5">
      <legend id={legendId} className="pb-1.5 text-sm font-medium text-foreground">
        Linked tasks (optional)
      </legend>
      {content}
      <FieldError id={errorId} message={error} />
    </fieldset>
  );
}

export function CreateHandoverDialog({
  projectId,
  teams,
  onCreated,
}: {
  projectId: string;
  /** The project's participating teams; the dialog needs two. */
  teams: ProjectDetail["teams"];
  onCreated: (handover: HandoverDetail) => void;
}) {
  const createHandover = useCreateHandover();
  const [open, setOpen] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  // Kept while the dialog is closed, so an accidental close loses no entries.
  const [values, setValues] = useState<FormValues>(emptyForm);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [alert, setAlert] = useState<FormAlert | null>(null);
  const titleId = useId();
  const titleErrorId = useId();
  const pending = createHandover.isPending;

  function changeOpen(next: boolean) {
    if (!next && pending) return;
    if (next) {
      // A newly opened form is a new submission.
      setIdempotencyKey(newIdempotencyKey());
      setAlert(null);
    }
    setOpen(next);
  }

  function change(patch: Partial<FormValues>) {
    setValues((current) => {
      const next = { ...current, ...patch };
      // Two teams: choosing one side picks the other.
      if (teams.length === 2 && patch.sendingTeamId !== undefined && next.receivingTeamId === "") {
        next.receivingTeamId = teams.find((team) => team.id !== patch.sendingTeamId)?.id ?? "";
      }
      if (patch.sendingTeamId !== undefined && next.receivingTeamId === patch.sendingTeamId) {
        next.receivingTeamId = "";
      }
      return next;
    });
    setErrors((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch)) {
        if (isFieldName(key)) delete next[key];
      }
      return next;
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const input = toInput(values);
    const local = localErrors(input);
    setErrors(local);
    setAlert(null);
    if (Object.keys(local).length > 0) return;
    try {
      const response = await createHandover.mutateAsync({ projectId, input, idempotencyKey });
      setOpen(false);
      setValues(emptyForm());
      setErrors({});
      onCreated(response.handover);
    } catch (error) {
      if (error instanceof ApiError && error.code === "VALIDATION_FAILED") {
        const split = fieldErrorsOf(error.fieldErrors);
        setErrors(split.fields);
        if (split.form.length > 0 || Object.keys(split.fields).length === 0) {
          setAlert({ title: "Check the form.", text: split.form[0] ?? error.message });
        }
        return;
      }
      setAlert(formAlertFor(error));
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" className={DIALOG_BUTTON}>
          <Plus aria-hidden="true" />
          New handover
        </Button>
      </DialogTrigger>
      <DialogContent data-handover-dialog="create" className={RESPONSIVE_DIALOG_FRAME}>
        <DialogHeader className="text-start">
          <DialogTitle>New handover</DialogTitle>
          <DialogDescription>
            Saved as a draft. The sending team keeps custody until the receiving team acknowledges it.
          </DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={titleId}>Title</Label>
              <Input
                id={titleId}
                value={values.title}
                maxLength={HANDOVER_TITLE_MAX_LENGTH}
                disabled={pending}
                autoComplete="off"
                aria-invalid={errors.title ? true : undefined}
                aria-describedby={errors.title ? titleErrorId : undefined}
                onChange={(event) => change({ title: event.target.value })}
              />
              <FieldError id={titleErrorId} message={errors.title} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <TeamSelect
                label="Sending team"
                value={values.sendingTeamId}
                teams={teams}
                excludeId=""
                error={errors.sendingTeamId}
                disabled={pending}
                onChange={(sendingTeamId) => change({ sendingTeamId })}
              />
              <TeamSelect
                label="Receiving team"
                value={values.receivingTeamId}
                teams={teams}
                excludeId={values.sendingTeamId}
                error={errors.receivingTeamId}
                disabled={pending}
                onChange={(receivingTeamId) => change({ receivingTeamId })}
              />
            </div>
            <TextField
              label="Deliverables (optional)"
              value={values.deliverables}
              error={errors.deliverables}
              disabled={pending}
              onChange={(deliverables) => change({ deliverables })}
            />
            <TextField
              label="Acceptance criteria (optional)"
              value={values.acceptanceCriteria}
              error={errors.acceptanceCriteria}
              disabled={pending}
              onChange={(acceptanceCriteria) => change({ acceptanceCriteria })}
            />
            <TextField
              label="Pending items (optional)"
              value={values.pendingItems}
              error={errors.pendingItems}
              disabled={pending}
              onChange={(pendingItems) => change({ pendingItems })}
            />
            <TaskChoices
              projectId={projectId}
              selected={values.taskIds}
              error={errors.taskIds}
              disabled={pending}
              onChange={(taskIds) => change({ taskIds })}
            />
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="always">
            {alert !== null ? (
              <Alert variant="destructive" data-create-handover-alert="">
                <AlertTitle>{alert.title}</AlertTitle>
                <AlertDescription>
                  <p>{alert.text}</p>
                </AlertDescription>
              </Alert>
            ) : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <DialogClose asChild>
                <Button type="button" variant="outline" className={DIALOG_BUTTON} disabled={pending}>
                  Close
                </Button>
              </DialogClose>
              <Button type="submit" className={DIALOG_BUTTON} disabled={pending}>
                {pending ? "Saving…" : "Save draft"}
              </Button>
            </div>
          </ResponsiveDialogPinned>
        </form>
      </DialogContent>
    </Dialog>
  );
}
