import { PUBLICATION_CADENCE_DAYS_MAX, publicationCadenceRequestSchema } from "@dotteam/shared/contracts/client-journey";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSetPublicationCadence } from "../../api/client-sharing";
import { FieldError, useOverviewWrite } from "../project-overview/overview-dialog";
import { parseDays } from "./sharing-logic";
import {
  DIALOG_FORM,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  SharingDialog,
  SharingDialogFooter,
  SharingWriteError,
  type SharingDialogProps,
} from "./sharing-dialog";

const FORBIDDEN_MESSAGE = "Only the owner, or a Director or CTO in one of this project's teams, can change the cadence.";

/** The 1-30 day window after which the client page says it awaits an update (`B04-L2-04`). */
export function CadenceDialog({ project, reload, refresh, returnFocus, onClose }: SharingDialogProps) {
  const setCadence = useSetPublicationCadence(project.id);
  const write = useOverviewWrite("publication-cadence", project, reload);
  const [days, setDays] = useState(String(project.publicationCadenceDays));
  const [invalid, setInvalid] = useState<string>();
  const fieldId = useId();
  const hintId = useId();
  const errorId = useId();
  const error = invalid ?? write.fieldError("cadenceDays");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (setCadence.isPending) return;
    const cadence = publicationCadenceRequestSchema.shape.cadenceDays.safeParse(parseDays(days));
    setInvalid(cadence.success ? undefined : cadence.error.issues[0]?.message);
    if (!cadence.success) return;
    const outcome = await write.run(
      ({ idempotencyKey, expectedVersion }) =>
        setCadence.mutateAsync({ input: { cadenceDays: cadence.data, expectedVersion }, idempotencyKey }),
      FORBIDDEN_MESSAGE,
    );
    if (outcome.ok) {
      toast.success("Update cadence saved.");
      onClose();
    } else {
      void refresh();
    }
  }

  return (
    <SharingDialog
      title="Change update cadence"
      description="After this many days without a new publication, the client page says it is awaiting an update. Nothing is published automatically."
      slot="publication-cadence"
      returnFocus={returnFocus}
      onClose={onClose}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fieldId}>Days between updates</Label>
            <Input
              id={fieldId}
              inputMode="numeric"
              autoComplete="off"
              value={days}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${hintId} ${errorId}` : hintId}
              onChange={(event) => {
                setDays(event.target.value);
                setInvalid(undefined);
              }}
            />
            <p id={hintId} className="text-sm text-text-secondary">
              1 to {PUBLICATION_CADENCE_DAYS_MAX} days.
            </p>
            <FieldError id={errorId} message={error} />
          </div>
        </ResponsiveDialogBody>
        <ResponsiveDialogPinned rule="mobile">
          <SharingWriteError error={write.error} reloaded={write.reloaded} shownFields={["cadenceDays"]} />
          <SharingDialogFooter submit="Save cadence" pendingLabel="Saving…" pending={setCadence.isPending} />
        </ResponsiveDialogPinned>
      </form>
    </SharingDialog>
  );
}
