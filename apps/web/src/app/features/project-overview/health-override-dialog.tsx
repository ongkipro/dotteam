import { PROJECT_HEALTH_LABELS } from "@dotteam/shared";
import { PLAN_REASON_MAX_LENGTH } from "@dotteam/shared/contracts/milestones";
import { PROJECT_HEALTH_VALUES, type ProjectDetail } from "@dotteam/shared/contracts/projects";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { healthDisplay } from "@/components/coordination/logic/health";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useOverrideProjectHealth } from "../../api/projects";
import { formatWibInstant } from "../../lib/format";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  FieldError,
  OverviewDialog,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  useOverviewWrite,
  WriteErrorAlert,
  type ReloadProject,
} from "./overview-dialog";

// Leader 7-day health override (`ui.project-overview`, TASK-092, DEC-022,
// `B03-L2-07`): `POST .../health/override` with a chosen health and a
// mandatory audited reason. The computed base health and its reason stay in
// view while choosing, and the badge keeps showing them beside the
// override's `Manual override by <Role> (computed: <Base>)` attribution. The
// trigger renders only when `allowedActions.overrideHealth` is true, so Staff
// and closed projects never see it; the Worker refuses them anyway (`403`).

type OverrideHealth = (typeof PROJECT_HEALTH_VALUES)[number];

const FORBIDDEN_MESSAGE = "Only the owner, or a Director or CTO in one of this project's teams, can override its health.";

export function HealthOverrideDialog({
  project,
  open,
  onOpenChange,
  reloadProject,
  returnFocus,
}: {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reloadProject: ReloadProject;
  returnFocus: () => void;
}) {
  return (
    <OverviewDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Override health"
      description="Sets the shown health for 7 days with an audited reason. The computed health stays visible beside it and returns when the override ends."
      slot="health-override"
      returnFocus={returnFocus}
    >
      <HealthOverrideForm project={project} reloadProject={reloadProject} onDone={() => onOpenChange(false)} />
    </OverviewDialog>
  );
}

function HealthOverrideForm({
  project,
  reloadProject,
  onDone,
}: {
  project: ProjectDetail;
  reloadProject: ReloadProject;
  onDone: () => void;
}) {
  const override = useOverrideProjectHealth();
  const write = useOverviewWrite("health-override", project, reloadProject);
  const [health, setHealth] = useState<OverrideHealth | null>(null);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState<{ health?: string; reason?: string }>({});
  const legendId = useId();
  const healthErrorId = useId();
  const reasonId = useId();
  const reasonErrorId = useId();
  const current = healthDisplay(project.health);
  const computed = project.health.computed;
  // The server may withdraw the override (for example after a 409 reload of a now closed project).
  const stillAllowed = project.allowedActions.overrideHealth;

  const healthError = missing.health ?? write.fieldError("health");
  const reasonError = missing.reason ?? write.fieldError("reason");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (override.isPending || !stillAllowed) return;
    const nextMissing = {
      ...(health === null ? { health: "Choose On track, At risk or Off track." } : {}),
      ...(reason.trim() === "" ? { reason: "Enter a reason." } : {}),
    };
    setMissing(nextMissing);
    if (health === null || Object.keys(nextMissing).length > 0) return;
    const outcome = await write.run(
      (session) =>
        override.mutateAsync({
          projectId: project.id,
          input: { health, reason: reason.trim(), expectedVersion: session.expectedVersion },
          idempotencyKey: session.idempotencyKey,
        }),
      FORBIDDEN_MESSAGE,
    );
    if (outcome.ok) {
      toast.success(`Health overridden to ${PROJECT_HEALTH_LABELS[health]} for 7 days.`);
      onDone();
    }
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <ResponsiveDialogBody className="gap-4">
        <div data-slot="override-computed" className="flex flex-col gap-0.5 rounded-md border border-border p-3 text-sm">
          <span className="text-text-secondary">Computed health now</span>
          <span className="font-medium text-foreground">{computed?.label ?? current.label}</span>
          <span className="break-words text-text-secondary [overflow-wrap:anywhere]">{current.reason}</span>
          {current.override !== null ? (
            <span className="text-text-secondary">
              Replaces the active override ({current.label}), which ends{" "}
              <time dateTime={current.override.expiresAt} className="tabular-nums">
                {formatWibInstant(current.override.expiresAt)}
              </time>
              .
            </span>
          ) : null}
        </div>
        <fieldset
          aria-labelledby={legendId}
          aria-describedby={healthError ? healthErrorId : undefined}
          aria-invalid={healthError ? true : undefined}
          className="flex min-w-0 flex-col gap-2"
        >
          <legend id={legendId} className="mb-2 font-medium text-foreground">
            Show health as
          </legend>
          {PROJECT_HEALTH_VALUES.map((value) => (
            <label
              key={value}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-border px-3 py-2",
                "hover:bg-surface has-[:checked]:border-brand has-[:checked]:bg-soft-indigo has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
              )}
            >
              <input
                type="radio"
                name="override-health"
                value={value}
                checked={health === value}
                disabled={override.isPending}
                onChange={() => {
                  setHealth(value);
                  setMissing((previous) => ({ ...previous, health: undefined }));
                }}
                className="size-4 shrink-0 accent-brand outline-none"
              />
              <span className="font-medium text-foreground">{PROJECT_HEALTH_LABELS[value]}</span>
            </label>
          ))}
          <FieldError id={healthErrorId} message={healthError} />
        </fieldset>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={reasonId}>Reason</Label>
          <Textarea
            id={reasonId}
            value={reason}
            maxLength={PLAN_REASON_MAX_LENGTH}
            rows={3}
            aria-invalid={reasonError ? true : undefined}
            aria-describedby={reasonError ? reasonErrorId : undefined}
            onChange={(event) => {
              setReason(event.target.value);
              setMissing((previous) => ({ ...previous, reason: undefined }));
            }}
            className="text-base md:text-sm"
          />
          <FieldError id={reasonErrorId} message={reasonError} />
        </div>
      </ResponsiveDialogBody>
      <ResponsiveDialogPinned rule="mobile">
        {stillAllowed ? null : (
          <p role="status" className="text-sm text-text-secondary">
            A health override is no longer available for this project.
          </p>
        )}
        <WriteErrorAlert error={write.error} reloaded={write.reloaded} shownFields={["health", "reason"]} />
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" className={DIALOG_BUTTON} disabled={override.isPending || !stillAllowed}>
            {override.isPending ? "Saving…" : "Override for 7 days"}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}
