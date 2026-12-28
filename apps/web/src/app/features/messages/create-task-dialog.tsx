import { isLeader } from "@dotteam/shared";
import type { CreateTaskFromMessageInput } from "@dotteam/shared/contracts/conversations";
import { TASK_PROJECT_CLOSED_REASON } from "@dotteam/shared/contracts/tasks";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { personName } from "@/components/execution/logic/task-labels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  RESPONSIVE_DIALOG_FRAME,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "@/components/ui/responsive-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ApiError } from "../../api/client";
import {
  conversationQueryKeys,
  forgetTaskAudience,
  recheckRoom,
  refreshMessages,
  showTaskOfMessage,
  useHeldMessage,
  useTaskAudience,
  useTaskProjects,
  type TaskProject,
} from "../../api/conversations";
import { useCreateTask } from "../../api/tasks";
import { formatWibInstant } from "../../lib/format";
import {
  emptyTaskForm,
  errorsAfterEdit,
  localErrors,
  splitFieldErrors,
  TaskFields,
  toCreateInput,
  type TaskFieldErrors,
  type TaskFormValues,
} from "../project-tasks/new-task-dialog";
import { useShellMe } from "../shell/use-shell-me";
import { noteReturn, opensElsewhere } from "./return-link";

// Create task from a message (`ui.task-source`, TASK-116, UI-11, DEC-034). The
// form starts empty and never takes a word of the message, which stands apart
// as a preview for the people of its room. The person confirms one audience,
// named by its revision: another project or a changed audience needs a new
// confirmation. After a lost answer the form is locked and only the same
// request goes again, with its key, so one form never makes two tasks.

/** The message a task is made from, by the pane it was chosen in. */
export interface TaskOrigin {
  messageId: string;
  /** The thread it was chosen in; `undefined` in the room. */
  rootId: string | undefined;
}

/** One request; repeated exactly as it is until its end is known. */
interface Attempt {
  projectId: string;
  input: CreateTaskFromMessageInput;
  key: string;
}

/** What was written for a message, in memory only and gone with the session. */
interface TaskDraft {
  projectId: string;
  values: TaskFormValues;
  /** Sent, and its end is not known. */
  attempt: Attempt | null;
}

const DRAFTS_KEY = ["message-task-drafts"] as const;

function keepDraft(queryClient: QueryClient, messageId: string, draft: TaskDraft): void {
  queryClient.setQueryDefaults(DRAFTS_KEY, { gcTime: Infinity });
  queryClient.setQueryData<TaskDraft>([...DRAFTS_KEY, messageId], draft);
}

function forgetDraft(queryClient: QueryClient, messageId: string): void {
  queryClient.removeQueries({ queryKey: [...DRAFTS_KEY, messageId], exact: true });
}

/** No answer, an unreadable one, or a 5xx, which can follow a commit. */
function isLost(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500 || (error.status >= 200 && error.status < 300);
}

interface Notice {
  title: string;
  text: string;
}

const UNKNOWN: Notice = {
  title: "No confirmation came back.",
  text: "The task may exist already. Check again: this sends the same request and never creates a second task.",
};
const AUDIENCE_CHANGED: Notice = {
  title: "The audience changed, so no task was created.",
  text: "Check who will see it now and confirm again. Your text is kept.",
};
const NOT_AVAILABLE: Notice = {
  title: "No task was created.",
  text: "This project or the message is not available to you any more. Your text is kept.",
};

const people = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;

/** A project by name; with its teams where another one has the same name. */
function projectLabel(project: TaskProject, all: readonly TaskProject[]): string {
  const isAmbiguous = all.some(({ id, name }) => id !== project.id && name === project.name);
  return isAmbiguous && project.teams.length > 0 ? `${project.name} (${project.teams.join(", ")})` : project.name;
}

export function CreateTaskDialog({
  conversationId,
  origin,
  defaultProjectId,
  available,
  returnFocus,
  onClose,
}: {
  conversationId: string;
  origin: TaskOrigin;
  /** The project of a discussion; `null` for a channel. */
  defaultProjectId: string | null;
  /** Whether the feature is still on. */
  available: boolean;
  returnFocus: () => void;
  onClose: () => void;
}) {
  const { messageId, rootId } = origin;
  const queryClient = useQueryClient();
  const router = useRouter();
  const { user, membership } = useShellMe();
  const leader = isLeader({ id: user.id, role: membership.role, capabilities: [] });
  const [draft] = useState(() => queryClient.getQueryData<TaskDraft>([...DRAFTS_KEY, messageId]));
  const [picked, setPicked] = useState(draft?.projectId ?? defaultProjectId ?? "");
  const [values, setValues] = useState(draft?.values ?? emptyTaskForm);
  const [attempt, setAttempt] = useState(draft?.attempt ?? null);
  /** The revision the person confirmed, never "the audience" as such. */
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [errors, setErrors] = useState<TaskFieldErrors & { project?: string; audience?: string }>({});
  const [notice, setNotice] = useState<Notice | null>(attempt === null ? null : UNKNOWN);
  const [pending, setPending] = useState<"creating" | "checking" | null>(null);
  const [created, setCreated] = useState<{ id: string; title: string; projectName: string } | null>(null);
  const { mutateAsync: createTask } = useCreateTask();
  const held = useHeldMessage(conversationId, rootId, messageId);
  const message = available ? held : null;
  const projects = useTaskProjects();
  // A project that takes no task any more is no choice, unless a request for it is still open.
  const projectId = attempt !== null || projects.data === undefined || projects.data.some(({ id }) => id === picked) ? picked : "";
  const audience = useTaskAudience(conversationId, messageId, message === null || created !== null ? "" : projectId);
  /** A check that failed or waits for the network shows no audience, so what it held before confirms nothing. */
  const isAudienceShown = audience.data !== undefined && !audience.isError && audience.fetchStatus !== "paused";
  const isConfirmed = attempt !== null || (isAudienceShown && confirmed === audience.data.audienceRevision);
  const locked = attempt !== null;

  const formRef = useRef<HTMLFormElement>(null);
  const audienceRef = useRef<HTMLDivElement>(null);
  const projectRef = useRef<HTMLButtonElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openTaskRef = useRef<HTMLAnchorElement>(null);
  /** Two quick submits are one. */
  const sending = useRef(false);
  /** The task page has the focus next. */
  const left = useRef(false);
  const projectFieldId = useId();
  const projectErrorId = useId();
  const audienceTitleId = useId();
  const audienceErrorId = useId();
  const confirmId = useId();

  useEffect(() => {
    if (created === null) keepDraft(queryClient, messageId, { projectId: picked, values, attempt });
  }, [queryClient, messageId, picked, values, attempt, created]);

  // Where to go on after an answer or a refused form: the controls were disabled meanwhile.
  const [focusOn, setFocusOn] = useState<{ target: "error" | "project" | "audience" | "submit" } | null>(null);
  useEffect(() => {
    if (focusOn === null) return;
    const invalid = focusOn.target === "error" ? formRef.current?.querySelector<HTMLElement>("[aria-invalid=true]") : null;
    const target = { error: audienceRef, project: projectRef, audience: audienceRef, submit: submitRef }[focusOn.target];
    (invalid ?? target.current ?? submitRef.current)?.focus();
  }, [focusOn]);
  // The fields about the message go with it, and Create task is off: Close is what is left.
  const isGone = message === null && created === null && pending === null;
  useEffect(() => {
    if (!isGone) return;
    const focused = document.activeElement;
    if (focused?.matches("input:enabled, textarea:enabled, button:enabled") && formRef.current?.contains(focused)) return;
    closeRef.current?.focus();
  }, [isGone]);
  useEffect(() => {
    if (created !== null) openTaskRef.current?.focus();
  }, [created]);

  async function send(next: Attempt, isRepeat: boolean) {
    if (sending.current) return;
    sending.current = true;
    setPending(isRepeat ? "checking" : "creating");
    setAttempt(next);
    setNotice(null);
    setErrors({});
    try {
      const { task } = await createTask({ projectId: next.projectId, input: next.input, idempotencyKey: next.key });
      forgetDraft(queryClient, messageId);
      showTaskOfMessage(queryClient, conversationId, messageId, { id: task.id, title: task.title, status: task.status });
      setCreated({ id: task.id, title: task.title, projectName: task.projectName });
    } catch (error) {
      const refusal = error instanceof ApiError ? error : null;
      if (refusal?.status === 401) return;
      if (refusal?.status === 404) {
        void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.taskProjects() });
        void recheckRoom(queryClient, conversationId);
      }
      // These come before the server looks for an earlier answer, so they say nothing about it.
      const isStillOpen = isRepeat && refusal !== null && [403, 404, 429].includes(refusal.status);
      if (isLost(error) || isStillOpen) {
        // The task may stand beside the message already.
        refreshMessages(queryClient, conversationId);
        setNotice(UNKNOWN);
        setFocusOn({ target: "submit" });
        return;
      }
      setAttempt(null);
      refused(refusal!, next.projectId);
    } finally {
      sending.current = false;
      setPending(null);
    }
  }

  /** Nothing was created. The next submit is a new request with its own key. */
  function refused(error: ApiError, forProject: string) {
    if (error.code === "VERSION_CONFLICT") {
      setConfirmed(null);
      forgetTaskAudience(queryClient, messageId, forProject);
      // The change can be that the project closed.
      void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.taskProjects() });
      setNotice(AUDIENCE_CHANGED);
      setFocusOn({ target: "audience" });
      return;
    }
    if (error.reason === TASK_PROJECT_CLOSED_REASON) {
      void queryClient.invalidateQueries({ queryKey: conversationQueryKeys.taskProjects() });
      setErrors({ project: "This project is closed now. Choose another one." });
      setFocusOn({ target: "error" });
      return;
    }
    if (error.code === "VALIDATION_FAILED") {
      const { fields, form } = splitFieldErrors(error.fieldErrors);
      setErrors(fields);
      if (form.length > 0 || Object.keys(fields).length === 0) setNotice({ title: "No task was created.", text: form[0] ?? error.message });
      setFocusOn({ target: "error" });
      return;
    }
    if (error.status === 404) setNotice(NOT_AVAILABLE);
    else if (error.status === 403) {
      setNotice({
        title: "No task was created.",
        text: "Only a Director, a CTO or the owner can set priority, dates, assignee or reviewer. Your role may have changed. Your text is kept.",
      });
    } else setNotice({ title: "No task was created.", text: "Try again. Your text is kept." });
    setFocusOn({ target: "submit" });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (message === null || created !== null) return;
    if (attempt !== null) return void send(attempt, true);
    const input = toCreateInput(values, leader);
    const found: typeof errors = localErrors(input);
    if (projectId === "") found.project = "Choose a project.";
    else if (!isConfirmed) {
      found.audience =
        !isAudienceShown ? "Wait until you see who will see the task." : "Confirm that you checked who will see the task.";
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return setFocusOn({ target: "error" });
    void send(
      { projectId, input: { ...input, sourceMessageId: messageId, audienceRevision: confirmed! }, key: `web-message-task:${crypto.randomUUID()}` },
      false,
    );
  }

  function change(patch: Partial<TaskFormValues>) {
    setValues((current) => ({ ...current, ...patch }));
    setErrors((current) => ({ ...errorsAfterEdit(current, patch), project: current.project, audience: current.audience }));
  }

  function chooseProject(next: string) {
    setPicked(next);
    setConfirmed(null);
    setNotice(null);
    // People of one project may not see the other one.
    change({ assignee: null, reviewer: null });
    setErrors((current) => ({ ...current, project: undefined, audience: undefined }));
  }

  function retryAudience() {
    if (audience.isFetching) return;
    // The button may go with the failure; the answer comes in this group.
    audienceRef.current?.focus();
    void audience.refetch();
  }

  async function retryProjects() {
    if (projects.isFetching) return;
    const { isSuccess } = await projects.refetch();
    if (isSuccess) setFocusOn({ target: "project" });
  }

  const isBusy = pending !== null;
  const isFixed = isBusy || locked;
  let audienceBody: ReactNode;
  if (projectId === "") {
    audienceBody = <p className="text-text-secondary">Choose a project first.</p>;
  } else if (!isAudienceShown && (audience.isError || audience.fetchStatus === "paused")) {
    const { error } = audience;
    const tooLarge = error instanceof ApiError ? error.fieldErrors.sourceMessageId?.[0] : undefined;
    audienceBody = (
      <div role="alert" className="flex flex-col items-start gap-2">
        <p className="text-danger-text">
          {tooLarge ??
            (error instanceof ApiError && error.status === 404
              ? "This project or the message is not available to you any more. Choose another project."
              : "Who will see the task could not be checked.")}
        </p>
        {tooLarge === undefined ? (
          <Button type="button" variant="outline" className={DIALOG_BUTTON} disabled={isFixed} aria-disabled={audience.isFetching} onClick={retryAudience}>
            {audience.isFetching ? "Checking…" : "Try again"}
          </Button>
        ) : null}
      </div>
    );
  } else if (audience.data === undefined) {
    audienceBody = (
      <p role="status" className="text-text-secondary">
        Checking who will see it…
      </p>
    );
  } else {
    const { project, projectViewerCount, source, sourceMemberCount } = audience.data;
    audienceBody = (
      <>
        <p>
          <span className="font-medium">{people(projectViewerCount)}</span> who {projectViewerCount === 1 ? "sees" : "see"} the project{" "}
          {project.name} will see the task with everything you write here.
        </p>
        <p className="text-text-secondary">
          The message stays in {source.name}. Only its {people(sourceMemberCount)} can open it from the task.
        </p>
        <div className="flex items-start gap-1 md:gap-2">
          <Checkbox
            id={confirmId}
            checked={isConfirmed}
            disabled={isFixed}
            aria-invalid={errors.audience ? true : undefined}
            aria-describedby={errors.audience ? audienceErrorId : undefined}
            onCheckedChange={(checked) => {
              setConfirmed(checked === true ? audience.data.audienceRevision : null);
              setErrors((current) => ({ ...current, audience: undefined }));
            }}
            className="max-md:-ms-3.5 md:size-6"
          />
          <label htmlFor={confirmId} className="flex min-h-11 items-center font-medium md:min-h-6">
            I checked who will see this task.
          </label>
        </div>
      </>
    );
  }

  const submitLabel =
    pending === "creating" ? "Creating…" : pending === "checking" ? "Checking…" : locked ? "Check again" : "Create task";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isBusy) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        data-slot="create-task-dialog"
        data-task-step={created !== null ? "created" : message === null ? "gone" : locked && !isBusy ? "unknown" : "form"}
        className={RESPONSIVE_DIALOG_FRAME}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!left.current) returnFocus();
        }}
      >
        <DialogHeader
          // The form scrolls between two rules, at every width: it is longer than the dialog.
          className={cn("min-w-0 text-start", created === null && "-mx-6 border-b border-border px-6 pb-4")}
        >
          <DialogTitle>{created === null ? "Create task from message" : "Task created"}</DialogTitle>
          <DialogDescription className="text-text-secondary [overflow-wrap:anywhere]">
            {created === null
              ? "Write the task in your own words. The message is not copied into it."
              : `“${created.title}” is in the Backlog of ${created.projectName}.`}
          </DialogDescription>
        </DialogHeader>
        {created !== null ? (
          <ResponsiveDialogPinned rule="mobile">
            <DialogFooter>
              <Button type="button" variant="outline" className={DIALOG_BUTTON} onClick={onClose}>
                Close
              </Button>
              <Button asChild className={DIALOG_BUTTON}>
                <Link
                  ref={openTaskRef}
                  to="/app/tasks/$taskId"
                  params={{ taskId: created.id }}
                  onClick={(event) => {
                    if (opensElsewhere(event)) return;
                    left.current = true;
                    noteReturn(router, { openedTaskOf: messageId });
                  }}
                >
                  Open task
                </Link>
              </Button>
            </DialogFooter>
          </ResponsiveDialogPinned>
        ) : (
          <form ref={formRef} noValidate aria-busy={isBusy} onSubmit={submit} className={`${DIALOG_FORM} gap-4`}>
            <ResponsiveDialogBody className="gap-4">
              {message === null ? (
                <Alert variant="destructive" data-slot="task-source-gone">
                  <AlertTitle>This message is not available to you any more.</AlertTitle>
                  <AlertDescription>
                    <p>
                      No task can be created from it.
                      {locked ? " The one you sent may exist already: look at the tasks of the project." : ""} You can still
                      copy your text.
                    </p>
                  </AlertDescription>
                </Alert>
              ) : (
                <>
                  <section
                    aria-label="Source message"
                    data-slot="task-source-preview"
                    className="flex flex-col gap-1 border-s-2 border-border ps-3"
                  >
                    <p className="text-text-secondary">Source, only for people in its conversation</p>
                    <p className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-medium [overflow-wrap:anywhere]">{personName(message.sender.name)}</span>
                      <time dateTime={message.createdAt} className="text-text-muted">
                        {formatWibInstant(message.createdAt)}
                      </time>
                    </p>
                    <p className="line-clamp-4 whitespace-pre-line [overflow-wrap:anywhere]">{message.text}</p>
                  </section>
                  <div className="flex flex-col gap-1.5">
                    <span id={projectFieldId} className="font-medium">
                      Project
                    </span>
                    <Select value={projectId} disabled={isFixed || projects.data === undefined} onValueChange={chooseProject}>
                      <SelectTrigger
                        ref={projectRef}
                        aria-labelledby={projectFieldId}
                        aria-invalid={errors.project ? true : undefined}
                        aria-describedby={errors.project ? projectErrorId : undefined}
                        className="h-11 w-full min-w-0 md:h-9"
                      >
                        <SelectValue placeholder={projects.data === undefined && !projects.isError ? "Loading projects…" : "Choose a project"} />
                      </SelectTrigger>
                      <SelectContent className="max-w-[calc(100vw-2rem)]">
                        {projects.data?.map((project) => (
                          <SelectItem key={project.id} value={project.id} className="[overflow-wrap:anywhere]">
                            {projectLabel(project, projects.data)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {errors.project ? (
                      <p id={projectErrorId} role="alert" className="text-danger-text">
                        {errors.project}
                      </p>
                    ) : null}
                    {projects.data?.length === 0 ? (
                      <p className="text-text-secondary">No open project takes a task from you now.</p>
                    ) : projects.data === undefined && (projects.errorUpdateCount > 0 || projects.fetchStatus === "paused") ? (
                      <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <p className="text-danger-text">The projects could not be loaded.</p>
                        <Button type="button" variant="outline" className={DIALOG_BUTTON} aria-disabled={projects.isFetching} onClick={() => void retryProjects()}>
                          Try again
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <div
                    ref={audienceRef}
                    role="group"
                    aria-labelledby={audienceTitleId}
                    tabIndex={-1}
                    data-slot="task-audience"
                    className="flex flex-col gap-2 rounded-md border border-border bg-surface p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring [overflow-wrap:anywhere]"
                  >
                    <p id={audienceTitleId} className="font-medium">
                      Who will see the task
                    </p>
                    {audienceBody}
                    {errors.audience ? (
                      <p id={audienceErrorId} role="alert" className="text-danger-text">
                        {errors.audience}
                      </p>
                    ) : null}
                  </div>
                </>
              )}
              <TaskFields
                projectId={projectId === "" || message === null ? null : projectId}
                leader={leader}
                values={values}
                errors={errors}
                // Text of a disabled field cannot be copied.
                pending={isFixed && message !== null}
                onChange={change}
              />
            </ResponsiveDialogBody>
            <ResponsiveDialogPinned rule="always">
              {notice === null || message === null ? null : (
                <div role="alert" data-slot="create-task-notice" className="text-sm">
                  <p className="font-medium text-danger-text">{notice.title}</p>
                  <p>{notice.text}</p>
                </div>
              )}
              <DialogFooter>
                <Button ref={closeRef} type="button" variant="outline" className={DIALOG_BUTTON} disabled={isBusy} onClick={onClose}>
                  {locked || message === null ? "Close" : "Cancel"}
                </Button>
                <Button ref={submitRef} type="submit" className={DIALOG_BUTTON} disabled={isBusy || message === null}>
                  {submitLabel}
                </Button>
              </DialogFooter>
            </ResponsiveDialogPinned>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
