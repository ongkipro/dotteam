import {
  GITHUB_EVENTS,
  GITHUB_REPO_FULL_NAME_MAX_LENGTH,
  type GithubEvent,
} from "@dotteam/shared/contracts/github-evidence";
import { createGithubMappingRequestSchema } from "@dotteam/shared/contracts/integrations";
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { createGithubMapping } from "../../api/integrations";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  FieldError,
  IntegrationAlert,
  IntegrationDialog,
  OneTimeSecretField,
  RepoFullName,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "./integration-dialog";
import {
  GITHUB_EVENT_DETAILS,
  githubSetupSteps,
  integrationCommandFailure,
  listLoadErrorDescription,
} from "./integration-logic";
import { useIntegrationsFollowUp, useVisibleProjectsForMappings } from "./integration-queries";

// Map GitHub repository dialog (`ui.integrations`, TASK-130, B05-L2-02).
// `webhookSecret` lives ONLY in `created` component state and is cleared
// immediately when the dialog closes or unmounts.

interface CreatedMapping {
  repoFullName: string;
  projectName: string;
  allowedEvents: GithubEvent[];
  webhookUrl: string;
  webhookSecret: string;
}

interface FieldErrors {
  repoFullName?: string;
  projectId?: string;
  allowedEvents?: string;
}

export function CreateMappingDialog({
  returnFocusRef,
  fallbackFocusRef,
  onClose,
}: {
  returnFocusRef: RefObject<HTMLElement | null>;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const projects = useVisibleProjectsForMappings(true);
  const followUp = useIntegrationsFollowUp();
  const [repoFullName, setRepoFullName] = useState("");
  const [projectId, setProjectId] = useState("");
  const [allowedEvents, setAllowedEvents] = useState<GithubEvent[]>([...GITHUB_EVENTS]);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [idempotencyKey] = useState(() => `web-gh-map-create:${crypto.randomUUID()}`);
  const [created, setCreated] = useState<CreatedMapping | null>(null);
  const copyUrlButtonRef = useRef<HTMLButtonElement>(null);
  const repoInputRef = useRef<HTMLInputElement>(null);
  const projectTriggerRef = useRef<HTMLButtonElement>(null);
  const firstEventRef = useRef<HTMLButtonElement>(null);
  const pendingFocusErrors = useRef<FieldErrors | null>(null);

  const repoId = useId();
  const repoHintId = useId();
  const repoErrorId = useId();
  const projectFieldId = useId();
  const projectErrorId = useId();
  const eventsLegendId = useId();
  const eventsErrorId = useId();

  useEffect(() => {
    if (created !== null) copyUrlButtonRef.current?.focus();
  }, [created]);

  useEffect(() => {
    const errorsToFocus = pendingFocusErrors.current;
    if (!errorsToFocus) return;
    pendingFocusErrors.current = null;
    const target =
      (errorsToFocus.repoFullName && repoInputRef.current) ||
      (errorsToFocus.projectId && projectTriggerRef.current) ||
      (errorsToFocus.allowedEvents && firstEventRef.current) ||
      null;
    if (target) {
      target.scrollIntoView({ block: "center" });
      target.focus();
    }
  }, [fieldErrors]);

  useEffect(() => {
    return () => {
      setCreated(null);
    };
  }, []);

  function toggleEvent(eventType: GithubEvent, checked: boolean) {
    setAllowedEvents((current) =>
      checked ? [...current, eventType] : current.filter((item) => item !== eventType),
    );
    setFieldErrors((current) => ({ ...current, allowedEvents: undefined }));
  }

  function handleClose() {
    if (busy.current) return;
    setCreated(null);
    onClose();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy.current) return;
    const parsed = createGithubMappingRequestSchema.safeParse({
      repoFullName,
      projectId,
      allowedEvents,
    });
    if (!parsed.success) {
      const nextErrors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === "repoFullName" && !nextErrors.repoFullName) nextErrors.repoFullName = issue.message;
        if (key === "projectId" && !nextErrors.projectId) nextErrors.projectId = issue.message;
        if (key === "allowedEvents" && !nextErrors.allowedEvents) nextErrors.allowedEvents = issue.message;
      }
      pendingFocusErrors.current = nextErrors;
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setNotice(null);
    busy.current = true;
    setPending(true);
    try {
      const response = await createGithubMapping(parsed.data, idempotencyKey);
      // Unblock closing as soon as the webhook setup data is received; the list refreshes in the background.
      busy.current = false;
      setPending(false);
      setCreated({
        repoFullName: response.mapping.repoFullName,
        projectName: response.mapping.project.name,
        allowedEvents: response.mapping.allowedEvents,
        webhookUrl: response.webhookUrl,
        webhookSecret: response.webhookSecret,
      });
      void followUp.refreshMappings();
    } catch (error) {
      await followUp.recheckSession(error);
      const failure = integrationCommandFailure(error, "mapping-create");
      if (failure.kind === "field") {
        const nextErrors: FieldErrors = {
          repoFullName: failure.fieldErrors.repoFullName,
          projectId: failure.fieldErrors.projectId,
          allowedEvents: failure.fieldErrors.allowedEvents,
        };
        pendingFocusErrors.current = nextErrors;
        setFieldErrors(nextErrors);
      } else if (failure.kind === "version-conflict") {
        setNotice({ title: "Repository not mapped", message: "This repository already has an active mapping." });
      } else {
        if (failure.kind === "refusal" || (failure.kind === "message" && failure.refresh)) {
          void followUp.refreshMappings();
        }
        setNotice({ title: "Repository not mapped", message: failure.message });
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (created !== null) {
    return (
      <IntegrationDialog
        title="Webhook setup"
        description={
          <>
            Configure the GitHub webhook for{" "}
            <RepoFullName name={created.repoFullName} className="text-sm font-medium text-foreground" /> linked to{" "}
            <strong className="font-semibold text-foreground">{created.projectName}</strong>.
          </>
        }
        slot="create-mapping"
        wide
        returnFocusRef={returnFocusRef}
        fallbackFocusRef={fallbackFocusRef}
        onClose={handleClose}
      >
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <OneTimeSecretField
              slot="one-time-webhook-url"
              label="Webhook URL"
              value={created.webhookUrl}
              copyLabel="Copy URL"
              copyButtonRef={copyUrlButtonRef}
              note="Paste this URL into the GitHub webhook Payload URL field."
            />
            <OneTimeSecretField
              slot="one-time-webhook-secret"
              label="Webhook secret"
              value={created.webhookSecret}
              copyLabel="Copy secret"
              note="Shown here once on creation and cleared when you close this dialog. Revealing it again is recorded in the audit log."
            />
            <div className="grid gap-2">
              <p className="text-sm font-medium text-foreground">Setup steps</p>
              <ol className="list-decimal space-y-1.5 ps-5 text-sm text-text-secondary">
                {githubSetupSteps(created.allowedEvents).map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </div>
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" className={DIALOG_BUTTON}>
                  Done
                </Button>
              </DialogClose>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </div>
      </IntegrationDialog>
    );
  }

  const projectsReady = projects.status === "ready";
  return (
    <IntegrationDialog
      title="Map repository"
      description="Maps one GitHub repository to a project you can see. Its pull requests and checks arrive as suggested evidence, which a person reviews."
      slot="create-mapping"
      wide
      busy={pending}
      returnFocusRef={returnFocusRef}
      fallbackFocusRef={fallbackFocusRef}
      onClose={handleClose}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={repoId}>Repository</Label>
            <Input
              ref={repoInputRef}
              id={repoId}
              value={repoFullName}
              maxLength={GITHUB_REPO_FULL_NAME_MAX_LENGTH}
              autoComplete="off"
              spellCheck={false}
              placeholder="owner/repository"
              disabled={pending}
              aria-invalid={fieldErrors.repoFullName ? true : undefined}
              aria-describedby={fieldErrors.repoFullName ? `${repoHintId} ${repoErrorId}` : repoHintId}
              onChange={(event) => {
                setRepoFullName(event.target.value);
                setFieldErrors((current) => ({ ...current, repoFullName: undefined }));
              }}
              className="font-mono"
            />
            <p id={repoHintId} className="text-sm text-text-secondary">
              Use the form owner/repository without .git. Stored in lowercase.
            </p>
            <FieldError id={repoErrorId} message={fieldErrors.repoFullName} />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={projectFieldId}>Project</Label>
            {projects.status === "loading" ? (
              <Skeleton className="h-11 w-full md:h-9" />
            ) : projects.status === "error" ? (
              <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-border p-3 text-sm">
                <p className="text-foreground">Projects could not be loaded.</p>
                <p className="text-text-secondary">{listLoadErrorDescription(projects.error)}</p>
                <Button
                  type="button"
                  variant="outline"
                  className={DIALOG_BUTTON}
                  disabled={projects.retrying}
                  onClick={projects.retry}
                >
                  {projects.retrying ? "Retrying…" : "Retry"}
                </Button>
              </div>
            ) : projects.status !== "ready" || projects.items.length === 0 ? (
              <p className="text-sm text-text-secondary">No visible projects are available to map.</p>
            ) : (
              <Select
                value={projectId}
                disabled={pending}
                onValueChange={(value) => {
                  setProjectId(value);
                  setFieldErrors((current) => ({ ...current, projectId: undefined }));
                }}
              >
                <SelectTrigger
                  ref={projectTriggerRef}
                  id={projectFieldId}
                  aria-invalid={fieldErrors.projectId ? true : undefined}
                  aria-describedby={fieldErrors.projectId ? projectErrorId : undefined}
                  className="w-full"
                >
                  <SelectValue placeholder="Choose a project" />
                </SelectTrigger>
                <SelectContent>
                  {projects.items.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <FieldError id={projectErrorId} message={fieldErrors.projectId} />
          </div>

          <div
            role="group"
            aria-labelledby={eventsLegendId}
            aria-invalid={fieldErrors.allowedEvents ? true : undefined}
            aria-describedby={fieldErrors.allowedEvents ? eventsErrorId : undefined}
            className="flex flex-col gap-2"
          >
            <p id={eventsLegendId} className="text-sm font-medium text-foreground">
              Events
            </p>
            <ul className="divide-y divide-border rounded-md border border-border">
              {GITHUB_EVENTS.map((eventType, index) => {
                const checkboxId = `${eventsLegendId}-${eventType}`;
                const details = GITHUB_EVENT_DETAILS[eventType];
                return (
                  <li key={eventType} className="flex min-h-11 items-start gap-3 px-3 py-2">
                    <Checkbox
                      ref={index === 0 ? firstEventRef : undefined}
                      id={checkboxId}
                      checked={allowedEvents.includes(eventType)}
                      disabled={pending}
                      className="mt-0.5 shrink-0 max-md:-mx-3.5 max-md:-mt-3 max-md:-mb-3.5"
                      onCheckedChange={(checked) => toggleEvent(eventType, checked === true)}
                    />
                    <label htmlFor={checkboxId} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5">
                      <span className="text-sm font-medium text-foreground">{details.label}</span>
                      <span className="text-xs text-text-secondary">{details.description}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <FieldError id={eventsErrorId} message={fieldErrors.allowedEvents} />
          </div>
        </ResponsiveDialogBody>
        <ResponsiveDialogPinned rule="always">
          {notice ? <IntegrationAlert title={notice.title} message={notice.message} /> : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className={DIALOG_BUTTON} disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              type="submit"
              className={DIALOG_BUTTON}
              disabled={pending || !projectsReady || projects.items.length === 0}
            >
              {pending ? "Mapping…" : "Map repository"}
            </Button>
          </DialogFooter>
        </ResponsiveDialogPinned>
      </form>
    </IntegrationDialog>
  );
}
