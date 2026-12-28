import type { OrgRole } from "@dotteam/shared";
import { formatRoleLabel } from "../../lib/format";
import { PROJECT_BRIEF_MAX_LENGTH, PROJECT_NAME_MAX_LENGTH } from "@dotteam/shared/contracts/projects";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { toast } from "sonner";
import { DataState } from "@/components/data-state/data-state";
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
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useFormField,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "../../api/client";
import { useMemberDirectory } from "../../api/members";
import { projectQueryKeys, useCreateProject } from "../../api/projects";
import { useTeamList } from "../../api/teams";
import type { MeResponse } from "../session/session-query";
import { shortcutDialogProps, type FormShortcut } from "../shell/form-shortcut";
import {
  attachableTeams,
  CREATE_PROJECT_FORM_FIELDS,
  createProjectResolver,
  eligibleOwners,
  emptyCreateProjectForm,
  splitServerFieldErrors,
  toCreateProjectInput,
  type CreateProjectFormValues,
} from "./create-project-form";
import { BOUNDED_LOADING_PULSE, REPORTING_MODE_LABELS } from "./project-display";
import { useCompleteList } from "./use-complete-list";

// UI-02 "New project" (TASK-044): a dialog, full screen below 768 px, for the
// `owner`, Directors and CTOs only. It creates a blank `draft` project through
// `POST /api/v1/projects` with one Idempotency-Key per open form (reused by
// every retry of that form), shows `422` field errors inline, explains `403`
// and `409` with a recovery, keeps the entries on any failure, and opens the
// new project on success.

/** One key per opened form; the Worker accepts `[A-Za-z0-9._:-]{1,128}`. */
function newIdempotencyKey(): string {
  return `web-project-create:${crypto.randomUUID()}`;
}

type FormAlert =
  | { kind: "forbidden" }
  | { kind: "conflict"; reason: string | null }
  | { kind: "invalid"; messages: string[] }
  | { kind: "failed"; status: number; message: string; requestId: string | null };

const FAILED_RETRY_TEXT = "Your entries are kept. Try again.";

function formAlertFor(error: unknown): FormAlert {
  if (!(error instanceof ApiError)) {
    return { kind: "failed", status: 0, message: "The project was not created.", requestId: null };
  }
  if (error.status === 403) return { kind: "forbidden" };
  if (error.status === 409) return { kind: "conflict", reason: error.reason };
  if (error.status === 400) {
    return {
      kind: "failed",
      status: 400,
      message: "The request was not accepted. Check the form, then try again.",
      requestId: error.requestId,
    };
  }
  return { kind: "failed", status: error.status, message: error.message, requestId: error.requestId };
}

function CreateProjectAlert({
  alert,
  onNewSubmission,
  onReviewProjects,
}: {
  alert: FormAlert;
  onNewSubmission: () => void;
  onReviewProjects: () => void;
}) {
  switch (alert.kind) {
    case "forbidden":
      return (
        <Alert variant="destructive" data-create-alert="forbidden">
          <AlertTitle>You cannot create this project.</AlertTitle>
          <AlertDescription>
            <p>
              Only the owner, a Director or a CTO can create a project, and Directors and CTOs only
              with teams they belong to. Your role or teams may have changed; your entries are kept.
            </p>
          </AlertDescription>
        </Alert>
      );
    case "conflict":
      return (
        <Alert variant="destructive" data-create-alert="conflict">
          <AlertTitle>This form was already submitted.</AlertTitle>
          <AlertDescription>
            <p>
              {alert.reason === "REPLAY_WINDOW_EXPIRED"
                ? "It was first sent more than a day ago, so it cannot be sent again as it is."
                : "It was sent earlier with different details, so a project may already exist."}{" "}
              Check the project list before you submit again.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" onClick={onReviewProjects}>
                Check the project list
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" onClick={onNewSubmission}>
                Submit as a new project
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      );
    case "invalid":
      return (
        <Alert variant="destructive" data-create-alert="invalid">
          <AlertTitle>Check the form.</AlertTitle>
          <AlertDescription>
            {alert.messages.map((message) => (
              <p key={message}>{message}</p>
            ))}
          </AlertDescription>
        </Alert>
      );
    case "failed":
      return (
        <Alert variant="destructive" data-create-alert="failed">
          <AlertTitle>The project was not created.</AlertTitle>
          <AlertDescription>
            <p>
              {alert.message} {FAILED_RETRY_TEXT}
            </p>
            {alert.requestId ? <p className="text-xs">Reference: {alert.requestId}</p> : null}
          </AlertDescription>
        </Alert>
      );
  }
}

/** 24 px checkboxes: the WCAG 2.5.8 minimum target, with the A1a control boundary. */
const CHECKBOX_CLASS = "size-6 rounded-md border-control-boundary [&_svg]:size-4";

const TEAMS_LEGEND_CLASS = "text-sm leading-none font-medium";

/** Checkbox group of the teams the caller may attach, with its loading and empty states. */
function TeamChoices({
  teams,
  failed,
  onRetry,
  value,
  onChange,
}: {
  teams: { id: string; name: string }[] | undefined;
  failed: boolean;
  onRetry: () => void;
  value: string[];
  onChange: (teamIds: string[]) => void;
}) {
  const { error, formMessageId } = useFormField();
  if (teams === undefined || teams.length === 0) {
    return (
      <>
        <p className={TEAMS_LEGEND_CLASS}>Teams</p>
        {teams !== undefined ? (
          <p className="text-sm text-text-secondary">
            You are not in a team yet. Ask the workspace owner to add you to a team before you create a
            project.
          </p>
        ) : failed ? (
          <DataState state="error" title="Teams could not be loaded." onRetry={onRetry} className="py-1" />
        ) : (
          <DataState state="loading" label="Loading teams…" rows={2} className={`py-1 ${BOUNDED_LOADING_PULSE}`} />
        )}
      </>
    );
  }
  return (
    <fieldset
      aria-describedby={error ? formMessageId : undefined}
      aria-invalid={error ? true : undefined}
      className="grid gap-x-4 gap-y-1 sm:grid-cols-2"
    >
      <legend className={`${TEAMS_LEGEND_CLASS} pb-2 ${error ? "text-destructive" : ""}`}>Teams</legend>
      {teams.map((team) => (
        <label
          key={team.id}
          className="flex min-h-11 items-center gap-3 rounded-md text-base text-foreground md:min-h-8 md:text-sm"
        >
          <Checkbox
            checked={value.includes(team.id)}
            onCheckedChange={(checked) =>
              onChange(checked === true ? [...value, team.id] : value.filter((teamId) => teamId !== team.id))
            }
            className={CHECKBOX_CLASS}
          />
          <span className="[overflow-wrap:anywhere]">{team.name}</span>
        </label>
      ))}
    </fieldset>
  );
}

function CreateProjectFields({
  form,
  me,
  onTeamsEmpty,
}: {
  form: UseFormReturn<CreateProjectFormValues>;
  me: MeResponse;
  onTeamsEmpty: (empty: boolean) => void;
}) {
  const role: OrgRole = me.membership.role;
  const teamList = useCompleteList(useTeamList());
  const directory = useCompleteList(useMemberDirectory());
  const teamIds = useWatch({ control: form.control, name: "teamIds" });
  const ownerUserId = useWatch({ control: form.control, name: "ownerUserId" });

  const teams = teamList.items ? attachableTeams(role, teamList.items) : undefined;
  const owners = directory.items ? eligibleOwners(directory.items, teamIds) : undefined;
  const ownerEligible = owners?.some((member) => member.id === ownerUserId) ?? true;
  const meEligible = owners?.some((member) => member.id === me.user.id) ?? false;
  const teamsEmpty = teams !== undefined && teams.length === 0;
  const singleTeamId = teams?.length === 1 ? teams[0]?.id : undefined;
  const defaultsApplied = useRef(false);

  useEffect(() => onTeamsEmpty(teamsEmpty), [teamsEmpty, onTeamsEmpty]);

  // A caller with exactly one attachable team starts with it chosen (once).
  useEffect(() => {
    if (defaultsApplied.current || teams === undefined) return;
    defaultsApplied.current = true;
    if (singleTeamId && form.getValues("teamIds").length === 0) {
      form.setValue("teamIds", [singleTeamId]);
    }
  }, [teams, singleTeamId, form]);

  // An owner who is not eligible for the chosen teams is cleared; the caller,
  // when eligible, is the default accountable owner.
  useEffect(() => {
    if (owners === undefined) return;
    if (ownerUserId !== "" && !ownerEligible) {
      form.setValue("ownerUserId", "");
    } else if (ownerUserId === "" && meEligible) {
      form.setValue("ownerUserId", me.user.id);
    }
  }, [owners, ownerUserId, ownerEligible, meEligible, me.user.id, form]);

  return (
    <>
      <FormField
        control={form.control}
        name="name"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Name</FormLabel>
            <FormControl>
              <Input maxLength={PROJECT_NAME_MAX_LENGTH} autoComplete="off" className="h-11 md:h-9" {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="teamIds"
        render={({ field }) => (
          <FormItem>
            <TeamChoices
              teams={teams}
              failed={teamList.isError}
              onRetry={teamList.retry}
              value={field.value}
              onChange={field.onChange}
            />
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="ownerUserId"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Accountable owner</FormLabel>
            {owners === undefined && directory.isError ? (
              <DataState
                state="error"
                title="Members could not be loaded."
                onRetry={directory.retry}
                className="py-1"
              />
            ) : (
              <Select value={field.value} onValueChange={field.onChange} disabled={owners === undefined}>
                <FormControl>
                  <SelectTrigger
                    ref={field.ref}
                    onBlur={field.onBlur}
                    className="w-full border-control-boundary data-[size=default]:h-11 md:data-[size=default]:h-9"
                  >
                    <SelectValue placeholder={owners === undefined ? "Loading members…" : "Choose an owner"} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {(owners ?? []).map((member) => (
                    <SelectItem key={member.id} value={member.id}>
                      {member.name} · {formatRoleLabel(member.role)}
                      {member.id === me.user.id ? " (you)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <FormDescription className="text-text-secondary">
              The owner, or a Director or CTO in one of the chosen teams.
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <FormField
          control={form.control}
          name="startDate"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Start date</FormLabel>
              <FormControl>
                <Input type="date" className="h-11 md:h-9" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="targetDate"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Target date</FormLabel>
              <FormControl>
                <Input type="date" className="h-11 md:h-9" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
      <FormField
        control={form.control}
        name="reportingMode"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Reporting</FormLabel>
            <Select value={field.value} onValueChange={field.onChange}>
              <FormControl>
                <SelectTrigger
                  ref={field.ref}
                  onBlur={field.onBlur}
                  className="w-full border-control-boundary data-[size=default]:h-11 md:data-[size=default]:h-9"
                >
                  <SelectValue />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                <SelectItem value="finite">{REPORTING_MODE_LABELS.finite}</SelectItem>
                <SelectItem value="retainer">{REPORTING_MODE_LABELS.retainer}</SelectItem>
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />
      {role === "owner" ? (
        <FormField
          control={form.control}
          name="requiresOwnerApproval"
          render={({ field }) => (
            <FormItem className="flex min-h-11 items-center gap-3 md:min-h-8">
              <FormControl>
                <Checkbox
                  ref={field.ref}
                  checked={field.value}
                  onCheckedChange={(checked) => field.onChange(checked === true)}
                  className={CHECKBOX_CLASS}
                />
              </FormControl>
              <FormLabel className="text-base font-normal md:text-sm">
                Out-of-scope changes need owner approval
              </FormLabel>
              <FormMessage />
            </FormItem>
          )}
        />
      ) : null}
      <FormField
        control={form.control}
        name="brief"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Brief (optional)</FormLabel>
            <FormControl>
              <Textarea rows={4} maxLength={PROJECT_BRIEF_MAX_LENGTH} className="min-h-24" {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </>
  );
}

export function CreateProjectDialog({ me, shortcut }: { me: MeResponse; shortcut?: FormShortcut }) {
  const [open, setOpen] = useState(shortcut !== undefined);
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [formAlert, setFormAlert] = useState<FormAlert | null>(null);
  const [teamsEmpty, setTeamsEmpty] = useState(false);
  const createProject = useCreateProject();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Kept while the dialog is closed, so an accidental close loses no entries.
  const form = useForm<CreateProjectFormValues>({
    resolver: createProjectResolver,
    defaultValues: emptyCreateProjectForm(),
  });
  const submitting = form.formState.isSubmitting;

  function changeOpen(next: boolean) {
    if (!next && submitting) return;
    if (next) {
      // A newly opened form is a new submission.
      setIdempotencyKey(newIdempotencyKey());
      setFormAlert(null);
    }
    setOpen(next);
    if (!next) shortcut?.onClose(false);
  }

  async function submit(values: CreateProjectFormValues) {
    setFormAlert(null);
    try {
      const response = await createProject.mutateAsync({
        input: toCreateProjectInput(values),
        idempotencyKey,
      });
      setOpen(false);
      shortcut?.onClose(true);
      form.reset(emptyCreateProjectForm());
      toast.success(`Project created: ${response.project.name}`);
      await navigate({ to: "/app/projects/$projectId", params: { projectId: response.project.id } });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        // The session boundary is already leaving the private view.
        return;
      }
      if (error instanceof ApiError && error.code === "VALIDATION_FAILED") {
        const { fields, form: formMessages } = splitServerFieldErrors(error.fieldErrors);
        let focus = true;
        for (const field of CREATE_PROJECT_FORM_FIELDS) {
          const message = fields[field];
          if (message) {
            form.setError(field, { type: "server", message }, { shouldFocus: focus });
            focus = false;
          }
        }
        if (formMessages.length > 0 || focus) {
          setFormAlert({ kind: "invalid", messages: formMessages.length > 0 ? formMessages : [error.message] });
        }
        return;
      }
      setFormAlert(formAlertFor(error));
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {shortcut === undefined ? (
        <DialogTrigger asChild>
          <Button type="button" className="h-11 md:h-9">
            <Plus aria-hidden="true" />
            New project
          </Button>
        </DialogTrigger>
      ) : null}
      <DialogContent
        showCloseButton={false}
        data-create-project=""
        {...(shortcut && shortcutDialogProps(shortcut))}
        className="top-0 left-0 flex h-dvh max-h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 sm:max-w-none md:top-[50%] md:left-[50%] md:h-auto md:max-h-[calc(100dvh-4rem)] md:max-w-lg md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-lg md:border"
      >
        <DialogHeader className="border-b border-border px-4 py-4 text-start md:px-6">
          <DialogTitle className="text-lg leading-6">New project</DialogTitle>
          <DialogDescription className="text-text-secondary">The project starts as a draft.</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            noValidate
            onSubmit={form.handleSubmit(submit)}
            aria-busy={submitting}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 md:px-6">
              {formAlert ? (
                <CreateProjectAlert
                  alert={formAlert}
                  onNewSubmission={() => {
                    setIdempotencyKey(newIdempotencyKey());
                    setFormAlert(null);
                  }}
                  onReviewProjects={() => {
                    void queryClient.invalidateQueries({ queryKey: projectQueryKeys.lists() });
                    setOpen(false);
                    if (shortcut === undefined) return;
                    shortcut.onClose(true);
                    void navigate({ to: "/app/projects" });
                  }}
                />
              ) : null}
              <CreateProjectFields form={form} me={me} onTeamsEmpty={setTeamsEmpty} />
            </div>
            <div className="flex flex-col-reverse gap-2 border-t border-border px-4 py-3 sm:flex-row sm:justify-end md:px-6">
              <DialogClose asChild>
                <Button type="button" variant="outline" disabled={submitting} className="h-11 md:h-9">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={submitting || teamsEmpty} className="h-11 md:h-9">
                {submitting ? "Creating…" : "Create project"}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
