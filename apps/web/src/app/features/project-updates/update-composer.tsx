import {
  projectUpdateDetailResponseSchema,
  UPDATE_NO_CHANGE_MESSAGE,
  updateSectionSchema,
  updateSummarySchema,
  type UpdateSuggestedBlocker,
} from "@dotteam/shared/contracts/updates";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { TaskStatusLabel } from "@/components/execution/task-labels";
import { wibToday } from "@/components/execution/logic/due-date";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ApiError, apiRequest } from "../../api/client";
import {
  updateQueryKeys,
  useCreateUpdate,
  useEditUpdate,
  usePostUpdate,
  useUpdateSuggestions,
} from "../../api/updates";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";
import {
  checkedTaskIds,
  completedTaskOptions,
  completedTasksProblem,
  ComposerKeys,
  composerFailure,
  composerPeriodProblem,
  composerTextFrom,
  createUpdateInput,
  defaultUpdatePeriod,
  editUpdateInput,
  isCompletedTaskChecked,
  type ComposerFailure,
  type ComposerRecord,
  type ComposerText,
  type UpdatePeriod,
} from "./update-composer-logic";

// The UI-04 update composer (`ui.project-updates`, TASK-069, `B02-L2-15`):
// period → completed tasks (checkboxes from the suggestion read, pre-checked
// and removable; never a typed list) → open blockers (live references, read
// only) → summary, active work, next steps. A new update or a draft is saved
// as a private draft and posted; a posted update is amended by its author (a
// new revision). Every command waits for the server: no optimistic success. A
// stale version (`409`) shows the conflict state with "Load latest version".

export type UpdateComposerMode =
  | { kind: "new" }
  | { kind: "draft"; record: ComposerRecord }
  | { kind: "amend"; record: ComposerRecord };

export type UpdateComposerOutcome = "posted" | "amended" | "closed";

/** `data-composer-state` of the composer form. */
export type UpdateComposerState = "editing" | "saving" | "draft-saved" | "conflict" | "failed";

type FieldName = "period" | "summary" | "activeWork" | "nextSteps" | "completedTasks";

const FIELD_ERROR_KEYS: Readonly<Record<string, FieldName>> = {
  periodStart: "period",
  periodEnd: "period",
  summary: "summary",
  activeWork: "activeWork",
  nextSteps: "nextSteps",
  completedTaskIds: "completedTasks",
  addCompletedTaskIds: "completedTasks",
  removeCompletedTaskIds: "completedTasks",
};

function firstIssue(result: { success: boolean; error?: { issues: readonly { message: string }[] } }): string | null {
  return result.success ? null : (result.error?.issues[0]?.message ?? "Check this field.");
}

function textErrors(text: ComposerText, checkedIds: readonly string[]): Partial<Record<FieldName, string>> {
  const errors: Partial<Record<FieldName, string>> = {};
  const period = composerPeriodProblem(text.periodStart, text.periodEnd);
  if (period !== null) errors.period = period;
  const summary = firstIssue(updateSummarySchema.safeParse(text.summary));
  if (summary !== null) errors.summary = summary;
  const activeWork = firstIssue(updateSectionSchema.safeParse(text.activeWork));
  if (activeWork !== null) errors.activeWork = activeWork;
  const nextSteps = firstIssue(updateSectionSchema.safeParse(text.nextSteps));
  if (nextSteps !== null) errors.nextSteps = nextSteps;
  const tasks = completedTasksProblem(checkedIds);
  if (tasks !== null) errors.completedTasks = tasks;
  return errors;
}

function serverFieldErrors(failure: ComposerFailure | null): Partial<Record<FieldName, string>> {
  const errors: Partial<Record<FieldName, string>> = {};
  if (failure?.kind !== "fields") return errors;
  for (const [key, messages] of Object.entries(failure.fieldErrors)) {
    const field = FIELD_ERROR_KEYS[key];
    const message = messages[0];
    if (field !== undefined && message !== undefined && errors[field] === undefined) errors[field] = message;
  }
  return errors;
}

const HEADINGS: Record<UpdateComposerMode["kind"], string> = {
  new: "New update",
  draft: "Edit draft",
  amend: "Amend update",
};

export function UpdateComposer({
  projectId,
  mode,
  onClose,
  onRecordSaved,
  className,
}: {
  projectId: string;
  mode: UpdateComposerMode;
  /** The record the composer now edits (after its first save). */
  onRecordSaved?: (recordId: string) => void;
  /** Called after posting, amending, or when the member closes the composer. */
  onClose: (outcome: UpdateComposerOutcome) => void;
  className?: string;
}) {
  const [today] = useState(() => wibToday());
  const [record, setRecord] = useState<ComposerRecord | null>(mode.kind === "new" ? null : mode.record);
  const amending = mode.kind === "amend" || record?.status === "posted";
  const [text, setText] = useState<ComposerText>(() =>
    composerTextFrom(mode.kind === "new" ? null : mode.record, defaultUpdatePeriod(today)),
  );
  // The last period the suggestion read accepts; a typed period with a problem keeps the previous list.
  const [queryPeriod, setQueryPeriod] = useState<UpdatePeriod>({ periodStart: text.periodStart, periodEnd: text.periodEnd });
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [state, setState] = useState<UpdateComposerState>("editing");
  const [failure, setFailure] = useState<ComposerFailure | null>(null);
  const [shownErrors, setShownErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const keys = useRef(new ComposerKeys());
  const headingRef = useRef<HTMLHeadingElement>(null);
  const queryClient = useQueryClient();
  const create = useCreateUpdate();
  const edit = useEditUpdate();
  const post = usePostUpdate();
  const suggestions = useUpdateSuggestions(projectId, queryPeriod);
  const ids = useId();

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const options = completedTaskOptions(record, suggestions.data?.completedTasks ?? []);
  const checked = checkedTaskIds(options, record, choices);
  const busy = state === "saving";
  const errors = { ...serverFieldErrors(failure), ...shownErrors };

  function changeText(field: keyof ComposerText, value: string) {
    const next = { ...text, [field]: value };
    setText(next);
    if (state === "draft-saved") setState("editing");
    if (field === "periodStart" || field === "periodEnd") {
      if (composerPeriodProblem(next.periodStart, next.periodEnd) === null) {
        setQueryPeriod({ periodStart: next.periodStart, periodEnd: next.periodEnd });
      }
    }
    if (shownErrors[fieldOf(field)] !== undefined) {
      setShownErrors((current) => ({ ...current, [fieldOf(field)]: undefined }));
    }
  }

  function fieldOf(field: keyof ComposerText): FieldName {
    return field === "periodStart" || field === "periodEnd" ? "period" : field;
  }

  function toggleTask(taskId: string, value: boolean) {
    setChoices((current) => new Map(current).set(taskId, value));
    if (state === "draft-saved") setState("editing");
    if (shownErrors.completedTasks !== undefined) setShownErrors((current) => ({ ...current, completedTasks: undefined }));
  }

  function validate(): boolean {
    const found = textErrors(text, checked);
    setShownErrors(found);
    if (Object.keys(found).length > 0) {
      setFailure(null);
      return false;
    }
    return true;
  }

  function fail(error: unknown) {
    const next =
      error instanceof ApiError ? composerFailure(error) : composerFailure({ code: "TEMPORARILY_UNAVAILABLE", message: "", fieldErrors: {} });
    setFailure(next);
    setState(next.kind === "conflict" ? "conflict" : "failed");
  }

  /** Saves the composer as the record (create, or only the changed fields); throws `ApiError` on failure. */
  async function save(): Promise<ComposerRecord> {
    if (record === null) {
      const input = createUpdateInput(text, checked);
      const response = await create.mutateAsync({ projectId, input, idempotencyKey: keys.current.keyFor("create", input) });
      keys.current.succeeded("create");
      return response.update;
    }
    const input = editUpdateInput(record, text, checked);
    if (input === null) return record;
    const response = await edit.mutateAsync({
      updateId: record.id,
      input,
      idempotencyKey: keys.current.keyFor("edit", { updateId: record.id, input }),
    });
    keys.current.succeeded("edit");
    return response.update;
  }

  function adopt(saved: ComposerRecord) {
    setRecord(saved);
    onRecordSaved?.(saved.id);
    setText(composerTextFrom(saved, defaultUpdatePeriod(today)));
    setChoices(new Map());
  }

  async function saveDraft() {
    if (busy || !validate()) return;
    if (amending && record !== null && editUpdateInput(record, text, checked) === null) {
      setFailure({ kind: "form", message: UPDATE_NO_CHANGE_MESSAGE });
      setState("failed");
      return;
    }
    setState("saving");
    setFailure(null);
    try {
      const saved = await save();
      adopt(saved);
      setSavedAt(saved.updatedAt);
      if (amending) {
        onClose("amended");
        return;
      }
      setState("draft-saved");
    } catch (error) {
      fail(error);
    }
  }

  async function postUpdate() {
    if (busy || !validate()) return;
    setState("saving");
    setFailure(null);
    try {
      const saved = await save();
      adopt(saved);
      const input = { expectedVersion: saved.version };
      await post.mutateAsync({
        updateId: saved.id,
        input,
        idempotencyKey: keys.current.keyFor("post", { updateId: saved.id, input }),
      });
      keys.current.succeeded("post");
      onClose("posted");
    } catch (error) {
      fail(error);
    }
  }

  async function loadLatest() {
    if (record === null) return;
    setState("saving");
    try {
      const latest = await queryClient.fetchQuery({
        queryKey: updateQueryKeys.detail(record.id),
        queryFn: ({ signal }) =>
          apiRequest(`/api/v1/updates/${encodeURIComponent(record.id)}`, {
            schema: projectUpdateDetailResponseSchema,
            signal,
          }),
        staleTime: 0,
      });
      adopt(latest.update);
      setQueryPeriod({ periodStart: latest.update.periodStart, periodEnd: latest.update.periodEnd });
      setFailure(null);
      setShownErrors({});
      setState("editing");
      headingRef.current?.focus();
    } catch (error) {
      fail(error);
    }
  }

  const heading = amending && mode.kind !== "amend" ? HEADINGS.amend : HEADINGS[mode.kind];
  const stateMessage =
    state === "saving"
      ? "Saving…"
      : state === "draft-saved"
        ? `Draft saved${savedAt ? ` ${formatWibInstant(savedAt)}` : ""}. Only you can see it until you post it.`
        : "";

  return (
    <section
      data-slot="update-composer"
      data-composer-mode={amending ? "amend" : record === null ? "new" : "draft"}
      data-composer-state={state}
      aria-labelledby={`${ids}-heading`}
      className={cn("flex min-w-0 flex-col gap-5 rounded-lg border border-border bg-background p-4 md:p-5", className)}
    >
      <h2
        ref={headingRef}
        id={`${ids}-heading`}
        tabIndex={-1}
        className="text-lg leading-6 font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {heading}
      </h2>

      <fieldset className="flex flex-col gap-2" aria-describedby={errors.period ? `${ids}-period-error` : undefined}>
        <legend className="mb-2 text-sm font-medium text-foreground">Period</legend>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-start`} className="text-sm text-text-secondary">
              From
            </label>
            <Input
              id={`${ids}-start`}
              type="date"
              value={text.periodStart}
              readOnly={busy}
              aria-invalid={errors.period ? true : undefined}
              onChange={(event) => changeText("periodStart", event.target.value)}
              className="h-11 w-44 md:h-9"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-end`} className="text-sm text-text-secondary">
              To
            </label>
            <Input
              id={`${ids}-end`}
              type="date"
              value={text.periodEnd}
              readOnly={busy}
              aria-invalid={errors.period ? true : undefined}
              onChange={(event) => changeText("periodEnd", event.target.value)}
              className="h-11 w-44 md:h-9"
            />
          </div>
        </div>
        {errors.period ? (
          <p id={`${ids}-period-error`} className="text-sm text-danger-text">
            {errors.period}
          </p>
        ) : null}
      </fieldset>

      <fieldset
        data-slot="update-completed-tasks"
        className="flex flex-col gap-2"
        aria-describedby={`${ids}-tasks-hint${errors.completedTasks ? ` ${ids}-tasks-error` : ""}`}
      >
        <legend className="mb-1 text-sm font-medium text-foreground">Completed tasks</legend>
        <p id={`${ids}-tasks-hint`} className="text-sm text-text-secondary">
          Tasks accepted as done in this period, from the task records. Clear a box to leave a task out.
        </p>
        <CompletedTaskList
          loading={suggestions.isPending && options.length === 0}
          failed={suggestions.isError && suggestions.data === undefined}
          onRetry={() => void suggestions.refetch()}
          truncated={suggestions.data?.completedTasksTruncated ?? false}
        >
          {options.length === 0 ? null : (
            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {options.map((option, index) => {
                const id = `${ids}-task-${index}`;
                return (
                  <li key={option.id} data-task-option={option.id} className="flex min-h-11 items-start gap-3 px-3 py-2.5">
                    <Checkbox
                      id={id}
                      checked={isCompletedTaskChecked(option, index, record, choices)}
                      disabled={busy}
                      onCheckedChange={(value) => toggleTask(option.id, value === true)}
                      className="mt-0.5 size-5 md:size-4"
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <label htmlFor={id} className="font-medium break-words text-foreground [overflow-wrap:anywhere]">
                        {option.title}
                      </label>
                      <span className="flex flex-wrap items-center gap-x-3 text-sm text-text-secondary">
                        <TaskStatusLabel status={option.status} />
                        {option.assigneeName !== null ? <span>{personName(option.assigneeName)}</span> : null}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CompletedTaskList>
        {errors.completedTasks ? (
          <p id={`${ids}-tasks-error`} className="text-sm text-danger-text">
            {errors.completedTasks}
          </p>
        ) : null}
      </fieldset>

      <ReferencedBlockers
        blockers={suggestions.data?.openBlockers}
        truncated={suggestions.data?.openBlockersTruncated ?? false}
      />

      <TextField
        id={`${ids}-summary`}
        label="Summary"
        required
        value={text.summary}
        error={errors.summary}
        readOnly={busy}
        rows={4}
        onChange={(value) => changeText("summary", value)}
      />
      <TextField
        id={`${ids}-active`}
        label="Active work"
        value={text.activeWork}
        error={errors.activeWork}
        readOnly={busy}
        rows={3}
        onChange={(value) => changeText("activeWork", value)}
      />
      <TextField
        id={`${ids}-next`}
        label="Next steps"
        value={text.nextSteps}
        error={errors.nextSteps}
        readOnly={busy}
        rows={3}
        onChange={(value) => changeText("nextSteps", value)}
      />

      {failure !== null && failure.kind !== "fields" ? (
        <div role="alert" data-slot="update-composer-failure" className="flex flex-col items-start gap-2">
          <p className="text-sm text-danger-text">{failure.message}</p>
          {failure.kind === "conflict" ? (
            <Button type="button" variant="outline" className="h-11 md:h-9" onClick={() => void loadLatest()}>
              Load latest version
            </Button>
          ) : null}
        </div>
      ) : null}
      {failure?.kind === "fields" ? (
        <p role="alert" className="text-sm text-danger-text">
          {failure.message}
        </p>
      ) : null}
      <p role="status" data-slot="update-composer-status" className={cn("text-sm text-text-secondary", stateMessage === "" && "sr-only")}>
        {stateMessage}
      </p>

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="h-11 md:h-9" disabled={busy} onClick={() => onClose("closed")}>
          {amending ? "Cancel" : "Close"}
        </Button>
        {amending ? (
          <Button
            type="button"
            className="h-11 md:h-9"
            disabled={busy || state === "conflict"}
            onClick={() => void saveDraft()}
          >
            {busy ? "Saving…" : "Save amendment"}
          </Button>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              className="h-11 md:h-9"
              disabled={busy || state === "conflict"}
              onClick={() => void saveDraft()}
            >
              Save draft
            </Button>
            <Button
              type="button"
              className="h-11 md:h-9"
              disabled={busy || state === "conflict"}
              onClick={() => void postUpdate()}
            >
              {busy ? "Saving…" : "Post update"}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

function CompletedTaskList({
  loading,
  failed,
  onRetry,
  truncated,
  children,
}: {
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  truncated: boolean;
  children: ReactNode;
}) {
  if (loading) {
    return (
      <div data-slot="data-state" data-status="loading" aria-busy="true" className="flex flex-col gap-2">
        <span role="status" className="sr-only">
          Loading completed tasks…
        </span>
        <Skeleton aria-hidden="true" className="h-11 w-full animate-none" />
        <Skeleton aria-hidden="true" className="h-11 w-full animate-none" />
      </div>
    );
  }
  if (failed) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2">
        <p className="text-sm text-foreground">Completed tasks could not be loaded.</p>
        <Button type="button" variant="outline" className="h-11 md:h-9" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }
  if (children === null) {
    return (
      <p data-slot="update-no-suggestions" className="text-sm text-text-secondary">
        No task was accepted as done in this period.
      </p>
    );
  }
  return (
    <>
      {children}
      {truncated ? <p className="text-sm text-text-secondary">Showing the 100 most recently completed tasks.</p> : null}
    </>
  );
}

/** Open blockers of the project as live references; nothing to type. */
function ReferencedBlockers({
  blockers,
  truncated,
}: {
  blockers: readonly UpdateSuggestedBlocker[] | undefined;
  truncated: boolean;
}) {
  const headingId = useId();
  if (blockers === undefined) return null;
  return (
    <section data-slot="update-referenced-blockers" aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium text-foreground">
        Open blockers
      </h3>
      {blockers.length === 0 ? (
        <p className="text-sm text-text-secondary">No open blockers on this project.</p>
      ) : (
        <>
          <p className="text-sm text-text-secondary">Shown with the update from the blocker records, always current.</p>
          <ul className="flex flex-col gap-1">
            {blockers.map((blocker) => (
              <li key={blocker.id} className="text-sm">
                <Link
                  to="/app/tasks/$taskId"
                  params={{ taskId: blocker.task.id }}
                  className="rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {blocker.task.title}
                </Link>
                <span className="text-text-secondary">
                  {" "}
                  · {blocker.impact} · Follow up {formatCalendarDate(blocker.followUpDate)}
                </span>
              </li>
            ))}
          </ul>
          {truncated ? <p className="text-sm text-text-secondary">Showing the first 100 open blockers.</p> : null}
        </>
      )}
    </section>
  );
}

function TextField({
  id,
  label,
  value,
  error,
  readOnly,
  rows,
  required = false,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  error: string | undefined;
  readOnly: boolean;
  rows: number;
  required?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {label}
        {required ? null : <span className="font-normal text-text-secondary"> (optional)</span>}
      </label>
      <Textarea
        id={id}
        value={value}
        rows={rows}
        readOnly={readOnly}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-20 bg-background"
      />
      {error ? (
        <p id={`${id}-error`} className="text-sm text-danger-text">
          {error}
        </p>
      ) : null}
    </div>
  );
}
