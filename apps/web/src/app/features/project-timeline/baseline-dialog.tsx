import {
  BASELINE_MILESTONES_MAX,
  PLAN_REASON_MAX_LENGTH,
  type BaselineMilestoneInput,
  type Milestone,
} from "@dotteam/shared/contracts/milestones";
import { Plus, Trash2 } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { formatProgressPercent } from "@/components/coordination/logic/progress";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useCreateBaseline } from "../../api/milestones";
import { formatCalendarDate } from "../../lib/format";
import type { ReloadPlan } from "./milestone-dialogs";
import {
  OWNER_APPROVAL_REFUSAL,
  parseWeight,
  timelineWriteError,
  type TimelineWriteError,
} from "./timeline-logic";
import {
  DIALOG_BUTTON,
  DIALOG_FIELD,
  DIALOG_FORM,
  FieldError,
  focusFirstInvalid,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  TimelineDialog,
  useDialogSession,
  WriteErrorAlert,
} from "./timeline-dialog";

// Baseline writes of the Timeline tab (`ui.project-timeline`, TASK-089,
// `B03-L2-04`, AC-05, DEC-020): a leader creates `v1` from milestones, and a
// revision `v2+` adds and excludes milestones with a mandatory reason. Earlier
// versions are never changed. The dialog opens only when the plan read's
// `allowedActions.createBaseline` allows it (on a `requiresOwnerApproval`
// project a revision is the owner's); the API decides again (`403`). The
// exclusions, milestone editor and reason scroll in a bounded body; the
// progress preview (the result of the edit), the form errors and the footer
// stay pinned below it at any number of milestones.

const FORBIDDEN_MESSAGE = "Only a Director, a CTO or the owner in this project's teams can change the baseline.";

interface MilestoneDraft {
  key: number;
  name: string;
  weight: string;
  startDate: string;
  targetDate: string;
  criteria: string;
}

function emptyDraft(key: number): MilestoneDraft {
  return { key, name: "", weight: "", startDate: "", targetDate: "", criteria: "" };
}

type DraftErrors = Partial<Record<"name" | "weight" | "targetDate", string>>;

function draftErrors(draft: MilestoneDraft): DraftErrors {
  const errors: DraftErrors = {};
  if (draft.name.trim() === "") errors.name = "Enter a milestone name.";
  if (parseWeight(draft.weight) === null) errors.weight = "Enter a whole-number weight of at least 1.";
  if (draft.targetDate === "") errors.targetDate = "Choose a target date.";
  else if (draft.startDate !== "" && draft.startDate > draft.targetDate) {
    errors.targetDate = "The target date cannot be before the start date.";
  }
  return errors;
}

function toInput(draft: MilestoneDraft): BaselineMilestoneInput {
  return {
    name: draft.name.trim(),
    criteria: draft.criteria.trim(),
    weight: parseWeight(draft.weight) ?? 0,
    startDate: draft.startDate === "" ? null : draft.startDate,
    targetDate: draft.targetDate,
  };
}

export function BaselineDialog({
  projectId,
  mode,
  currentVersion,
  milestones,
  projectVersion,
  requiresOwnerApproval,
  open,
  onOpenChange,
  reloadPlan,
  returnFocus,
  onCreated,
}: {
  projectId: string;
  /** `initial` creates `v1`; `revision` creates the next version. */
  mode: "initial" | "revision";
  currentVersion: number | null;
  /** Milestones of the current baseline (revision only). */
  milestones: readonly Milestone[];
  projectVersion: number;
  requiresOwnerApproval: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reloadPlan: ReloadPlan;
  returnFocus: () => void;
  onCreated: (version: number) => void;
}) {
  const nextVersion = (currentVersion ?? 0) + 1;
  return (
    <TimelineDialog
      open={open}
      onOpenChange={onOpenChange}
      returnFocus={returnFocus}
      slot={mode === "initial" ? "create-baseline" : "revise-baseline"}
      wide
      title={mode === "initial" ? "Create baseline v1" : `Revise baseline: v${nextVersion}`}
      description={
        mode === "initial"
          ? "The first baseline fixes the milestones and weights that progress is measured against."
          : `v${currentVersion ?? 1} stays readable in the history. Add or exclude milestones and give the reason.`
      }
    >
      <BaselineForm
        projectId={projectId}
        mode={mode}
        milestones={milestones}
        projectVersion={projectVersion}
        requiresOwnerApproval={requiresOwnerApproval}
        reloadPlan={reloadPlan}
        onCreated={(version) => {
          onCreated(version);
          onOpenChange(false);
        }}
      />
    </TimelineDialog>
  );
}

function BaselineForm({
  projectId,
  mode,
  milestones,
  projectVersion,
  requiresOwnerApproval,
  reloadPlan,
  onCreated,
}: {
  projectId: string;
  mode: "initial" | "revision";
  milestones: readonly Milestone[];
  projectVersion: number;
  requiresOwnerApproval: boolean;
  reloadPlan: ReloadPlan;
  onCreated: (version: number) => void;
}) {
  const ids = useId();
  const create = useCreateBaseline();
  const { session, restart } = useDialogSession(mode === "initial" ? "baseline-v1" : "baseline-revision", projectVersion);
  const [drafts, setDrafts] = useState<MilestoneDraft[]>(() => (mode === "initial" ? [emptyDraft(0)] : []));
  const [nextKey, setNextKey] = useState(1);
  const [reason, setReason] = useState("");
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [showErrors, setShowErrors] = useState(false);
  // A local refusal (which milestones the baseline keeps) clears once the set
  // of milestones changes; a server field refusal stays until the next submit.
  const [formMessage, setFormMessage] = useState<{ text: string; local: boolean } | null>(null);
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<TimelineWriteError | null>(null);
  const [reloaded, setReloaded] = useState(false);

  const excludable = milestones.filter((milestone) => milestone.status !== "excluded");
  const kept = excludable.filter((milestone) => !excluded.has(milestone.id));
  const addedWeight = drafts.reduce((sum, draft) => sum + (parseWeight(draft.weight) ?? 0), 0);
  const totalWeight = kept.reduce((sum, milestone) => sum + milestone.weight, 0) + addedWeight;
  const verifiedWeight = kept
    .filter((milestone) => milestone.status === "verified")
    .reduce((sum, milestone) => sum + milestone.weight, 0);

  function clearLocalMessage() {
    setFormMessage((current) => (current?.local === true ? null : current));
  }

  function change(key: number, patch: Partial<MilestoneDraft>) {
    setDrafts((current) => current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending) return;
    setShowErrors(true);
    setError(null);
    setReloaded(false);
    const rowsValid = drafts.every((draft) => Object.keys(draftErrors(draft)).length === 0);
    const trimmedReason = reason.trim();
    let message: string | null = null;
    if (mode === "initial" && drafts.length === 0) message = "Add at least one milestone to the first baseline.";
    if (mode === "revision" && drafts.length === 0 && excluded.size === 0) message = "Add or exclude at least one milestone.";
    if (kept.length + drafts.length > BASELINE_MILESTONES_MAX || drafts.length > BASELINE_MILESTONES_MAX) {
      message = `A baseline keeps 1-${BASELINE_MILESTONES_MAX} milestones.`;
    }
    if (kept.length + drafts.length === 0 && mode === "revision") message = `A baseline keeps 1-${BASELINE_MILESTONES_MAX} milestones.`;
    const nextReasonError =
      mode === "revision" && trimmedReason === ""
        ? "A baseline revision requires a reason."
        : trimmedReason.length > PLAN_REASON_MAX_LENGTH
          ? `Use at most ${PLAN_REASON_MAX_LENGTH} characters.`
          : undefined;
    setFormMessage(message === null ? null : { text: message, local: true });
    setReasonError(nextReasonError);
    if (!rowsValid || message !== null || nextReasonError !== undefined) {
      // A pinned form message is already in view; a field error may not be.
      if (message === null) focusFirstInvalid(event.currentTarget);
      return;
    }
    let response: Awaited<ReturnType<typeof create.mutateAsync>>;
    try {
      response = await create.mutateAsync({
        projectId,
        input: {
          expectedVersion: session.expectedVersion,
          reason: mode === "revision" ? trimmedReason : null,
          addMilestones: drafts.map(toInput),
          excludeMilestoneIds: [...excluded],
        },
        idempotencyKey: session.idempotencyKey,
      });
    } catch (caught) {
      const next = timelineWriteError(caught, requiresOwnerApproval && mode === "revision" ? OWNER_APPROVAL_REFUSAL : FORBIDDEN_MESSAGE);
      if (next.kind === "conflict") {
        const fresh = await reloadPlan();
        restart(fresh?.projectVersion ?? projectVersion);
        // Exclusions of milestones that left the current baseline are dropped; typed entries stay.
        const freshIds = new Set(fresh?.milestones.map((milestone) => milestone.id) ?? []);
        setExcluded((current) => new Set([...current].filter((id) => freshIds.has(id))));
        setReloaded(true);
      } else {
        if (next.kind === "fields") {
          setReasonError(next.fields.reason);
          const other = Object.entries(next.fields).find(([field]) => field !== "reason");
          const text = other?.[1] ?? (next.fields.reason === undefined ? next.message : null);
          setFormMessage(text === null ? null : { text, local: false });
        } else {
          setError(next);
        }
      }
      return;
    }
    toast.success(`Baseline v${response.baseline.version} saved.`);
    onCreated(response.baseline.version);
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-5`}>
      <ResponsiveDialogBody data-slot="timeline-dialog-body" className="gap-5">
        {mode === "revision" ? (
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 font-medium text-foreground">Exclude milestones (optional)</legend>
            {excludable.length === 0 ? (
              <p className="text-text-secondary">The current baseline has no milestone to exclude.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                {excludable.map((milestone, index) => {
                  const id = `${ids}-exclude-${index}`;
                  return (
                    <li key={milestone.id} data-exclude-milestone={milestone.id} className="flex min-h-11 items-center gap-3 px-3 py-2">
                      <Checkbox
                        id={id}
                        checked={excluded.has(milestone.id)}
                        disabled={create.isPending}
                        onCheckedChange={(value) => {
                          clearLocalMessage();
                          setExcluded((current) => {
                            const next = new Set(current);
                            if (value === true) next.add(milestone.id);
                            else next.delete(milestone.id);
                            return next;
                          });
                        }}
                        className="size-6"
                      />
                      <label htmlFor={id} className="flex min-h-11 min-w-0 flex-1 flex-col justify-center md:min-h-0">
                        <span className="break-words text-foreground [overflow-wrap:anywhere]">Exclude {milestone.name}</span>
                        <span className="text-text-secondary">
                          Weight {milestone.weight} · Target {formatCalendarDate(milestone.targetDate)}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>
        ) : null}

        <fieldset className="flex min-w-0 flex-col gap-3">
          <legend className="mb-2 font-medium text-foreground">
            {mode === "initial" ? "Milestones" : "Add milestones"}
          </legend>
          {drafts.length === 0 ? <p className="text-text-secondary">No milestone added.</p> : null}
          {drafts.map((draft, index) => {
            const errors = showErrors ? draftErrors(draft) : {};
            const base = `${ids}-m${draft.key}`;
            return (
              <div
                key={draft.key}
                role="group"
                aria-label={`New milestone ${index + 1}`}
                data-milestone-draft={index}
                className="flex flex-col gap-3 rounded-lg border border-border p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">New milestone {index + 1}</span>
                  {mode === "revision" || drafts.length > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className={DIALOG_BUTTON}
                      disabled={create.isPending}
                      onClick={() => {
                        clearLocalMessage();
                        setDrafts((current) => current.filter((candidate) => candidate.key !== draft.key));
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                      Remove<span className="sr-only"> new milestone {index + 1}</span>
                    </Button>
                  ) : null}
                </div>
                <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_8rem]">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor={`${base}-name`}>Name</Label>
                    <Input
                      id={`${base}-name`}
                      value={draft.name}
                      maxLength={120}
                      disabled={create.isPending}
                      aria-invalid={errors.name ? true : undefined}
                      aria-describedby={errors.name ? `${base}-name-error` : undefined}
                      onChange={(event) => change(draft.key, { name: event.target.value })}
                      className={DIALOG_FIELD}
                    />
                    <FieldError id={`${base}-name-error`} message={errors.name} />
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor={`${base}-weight`}>Weight</Label>
                    <Input
                      id={`${base}-weight`}
                      value={draft.weight}
                      inputMode="numeric"
                      disabled={create.isPending}
                      aria-invalid={errors.weight ? true : undefined}
                      aria-describedby={errors.weight ? `${base}-weight-error` : undefined}
                      onChange={(event) => change(draft.key, { weight: event.target.value })}
                      className={DIALOG_FIELD}
                    />
                    <FieldError id={`${base}-weight-error`} message={errors.weight} />
                  </div>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor={`${base}-start`}>Start date (optional)</Label>
                    <Input
                      id={`${base}-start`}
                      type="date"
                      value={draft.startDate}
                      disabled={create.isPending}
                      onChange={(event) => change(draft.key, { startDate: event.target.value })}
                      className={DIALOG_FIELD}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor={`${base}-target`}>Target date</Label>
                    <Input
                      id={`${base}-target`}
                      type="date"
                      value={draft.targetDate}
                      disabled={create.isPending}
                      aria-invalid={errors.targetDate ? true : undefined}
                      aria-describedby={errors.targetDate ? `${base}-target-error` : undefined}
                      onChange={(event) => change(draft.key, { targetDate: event.target.value })}
                      className={DIALOG_FIELD}
                    />
                    <FieldError id={`${base}-target-error`} message={errors.targetDate} />
                  </div>
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor={`${base}-criteria`}>Acceptance criteria (optional)</Label>
                  <Textarea
                    id={`${base}-criteria`}
                    value={draft.criteria}
                    rows={2}
                    disabled={create.isPending}
                    onChange={(event) => change(draft.key, { criteria: event.target.value })}
                    className="text-base md:text-sm"
                  />
                </div>
              </div>
            );
          })}
          <Button
            type="button"
            variant="outline"
            className={`${DIALOG_BUTTON} self-start`}
            disabled={create.isPending || drafts.length >= BASELINE_MILESTONES_MAX}
            onClick={() => {
              clearLocalMessage();
              setDrafts((current) => [...current, emptyDraft(nextKey)]);
              setNextKey((key) => key + 1);
            }}
          >
            <Plus aria-hidden="true" />
            Add milestone
          </Button>
        </fieldset>

        {mode === "revision" ? (
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={`${ids}-reason`}>Reason for this revision</Label>
            <Textarea
              id={`${ids}-reason`}
              value={reason}
              rows={3}
              maxLength={PLAN_REASON_MAX_LENGTH}
              disabled={create.isPending}
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={reasonError ? `${ids}-reason-error` : undefined}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonError(undefined);
              }}
              className="text-base md:text-sm"
            />
            <FieldError id={`${ids}-reason-error`} message={reasonError} />
          </div>
        ) : null}
      </ResponsiveDialogBody>
      <ResponsiveDialogPinned data-slot="timeline-dialog-pinned" rule="always">
        <p data-slot="baseline-preview" className="text-text-secondary tabular-nums">
          {totalWeight > 0
            ? `Progress with this ${mode === "initial" ? "baseline" : "revision"}: ${formatProgressPercent((100 * verifiedWeight) / totalWeight)} (verified weight ${verifiedWeight} of ${totalWeight}).`
            : "Progress with this baseline: Unknown until a milestone has a weight."}
        </p>
        {formMessage !== null ? (
          <p role="alert" data-slot="field-error" className="text-danger-text">
            {formMessage.text}
          </p>
        ) : null}
        <WriteErrorAlert error={error} reloaded={reloaded} />
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" className={DIALOG_BUTTON} disabled={create.isPending}>
            {create.isPending ? "Saving…" : mode === "initial" ? "Create baseline" : "Save revision"}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}
