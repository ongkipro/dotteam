import {
  PERIOD_KPI_NAME_MAX_LENGTH,
  PERIOD_KPI_SOURCE_MAX_LENGTH,
  PERIOD_KPI_UNIT_MAX_LENGTH,
  type PeriodKpi,
  type UpdatePeriodKpiInput,
} from "@dotteam/shared/contracts/milestones";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { UNKNOWN_VALUE } from "@/components/coordination/logic/progress";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCreatePeriodKpi, useUpdatePeriodKpi } from "../../api/milestones";
import type { ReloadPlan } from "./milestone-dialogs";
import { parseKpiNumber, timelineWriteError, type TimelineWriteError } from "./timeline-logic";
import {
  DIALOG_BODY,
  DIALOG_BUTTON,
  DIALOG_FIELD,
  DIALOG_FORM,
  FieldError,
  focusFirstInvalid,
  TimelineDialog,
  useDialogSession,
  WriteErrorAlert,
} from "./timeline-dialog";

// Retainer period KPI dialog of the Timeline tab (`ui.project-timeline`,
// TASK-089, DEC-024, `B03-L2-05`): a leader adds a KPI or edits one. An empty
// actual is sent as `null` and reads `Unknown`, never `0`; a retainer never
// gets a percentage or a 0–100 % bar. Edit sends only the changed fields with
// the KPI's version. The fields scroll in a bounded body above the pinned
// errors and footer, so field errors on a phone never push `Add KPI` away.

const FORBIDDEN_MESSAGE = "Only a Director, a CTO or the owner in this project's teams can change period KPIs.";

type KpiField = "name" | "periodStart" | "periodEnd" | "target" | "actual" | "unit" | "measurementSource";

interface KpiValues {
  name: string;
  periodStart: string;
  periodEnd: string;
  target: string;
  actual: string;
  unit: string;
  measurementSource: string;
}

function valuesOf(kpi: PeriodKpi | null): KpiValues {
  if (kpi === null) {
    return { name: "", periodStart: "", periodEnd: "", target: "", actual: "", unit: "", measurementSource: "" };
  }
  return {
    name: kpi.name,
    periodStart: kpi.periodStart,
    periodEnd: kpi.periodEnd,
    target: String(kpi.target),
    actual: kpi.actual === UNKNOWN_VALUE ? "" : String(kpi.actual),
    unit: kpi.unit,
    measurementSource: kpi.measurementSource,
  };
}

export function PeriodKpiDialog({
  projectId,
  kpi,
  open,
  onOpenChange,
  reloadPlan,
  returnFocus,
  onSaved,
}: {
  projectId: string;
  /** `null` adds a KPI. */
  kpi: PeriodKpi | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reloadPlan: ReloadPlan;
  returnFocus: () => void;
  onSaved: (name: string) => void;
}) {
  return (
    <TimelineDialog
      open={open}
      onOpenChange={onOpenChange}
      returnFocus={returnFocus}
      slot={kpi === null ? "create-kpi" : "edit-kpi"}
      title={kpi === null ? "Add period KPI" : "Edit period KPI"}
      description="Retainer progress is reported as period targets and actuals. Leave the actual empty until it is measured: it reads Unknown."
    >
      <PeriodKpiForm
        projectId={projectId}
        kpi={kpi}
        reloadPlan={reloadPlan}
        onSaved={(name) => {
          onSaved(name);
          onOpenChange(false);
        }}
      />
    </TimelineDialog>
  );
}

function PeriodKpiForm({
  projectId,
  kpi,
  reloadPlan,
  onSaved,
}: {
  projectId: string;
  kpi: PeriodKpi | null;
  reloadPlan: ReloadPlan;
  onSaved: (name: string) => void;
}) {
  const ids = useId();
  const create = useCreatePeriodKpi();
  const update = useUpdatePeriodKpi();
  const pending = create.isPending || update.isPending;
  const { session, restart } = useDialogSession(kpi === null ? "kpi-create" : "kpi-edit", kpi?.version ?? 1);
  // The edit's comparison basis: the KPI as loaded, refreshed after a `409` reload.
  const [initial, setInitial] = useState<KpiValues>(() => valuesOf(kpi));
  const [values, setValues] = useState<KpiValues>(initial);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<KpiField, string>>>({});
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [error, setError] = useState<TimelineWriteError | null>(null);
  const [reloaded, setReloaded] = useState(false);

  function change(field: KpiField, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError(null);
    setReloaded(false);
    setFormMessage(null);
    const local: Partial<Record<KpiField, string>> = {};
    if (values.name.trim() === "") local.name = "Enter a KPI name.";
    if (values.periodStart === "") local.periodStart = "Choose the first day of the period.";
    if (values.periodEnd === "") local.periodEnd = "Choose the last day of the period.";
    else if (values.periodStart !== "" && values.periodEnd < values.periodStart) {
      local.periodEnd = "The period cannot end before it starts.";
    }
    const target = parseKpiNumber(values.target);
    if (!target.ok || target.value === null) local.target = "Enter a number.";
    const actual = parseKpiNumber(values.actual);
    if (!actual.ok) local.actual = "Enter a number, or leave it empty for Unknown.";
    setFieldErrors(local);
    if (Object.keys(local).length > 0 || !target.ok || target.value === null || !actual.ok) {
      focusFirstInvalid(event.currentTarget);
      return;
    }

    const next = {
      name: values.name.trim(),
      periodStart: values.periodStart,
      periodEnd: values.periodEnd,
      target: target.value,
      actual: actual.value,
      unit: values.unit.trim(),
      measurementSource: values.measurementSource.trim(),
    };
    try {
      if (kpi === null) {
        await create.mutateAsync({ projectId, input: next, idempotencyKey: session.idempotencyKey });
      } else {
        const before = initial;
        const changed: UpdatePeriodKpiInput = { expectedVersion: session.expectedVersion };
        if (next.name !== before.name.trim()) changed.name = next.name;
        if (next.periodStart !== before.periodStart) changed.periodStart = next.periodStart;
        if (next.periodEnd !== before.periodEnd) changed.periodEnd = next.periodEnd;
        if (String(next.target) !== before.target) changed.target = next.target;
        if ((next.actual === null ? "" : String(next.actual)) !== before.actual) changed.actual = next.actual;
        if (next.unit !== before.unit.trim()) changed.unit = next.unit;
        if (next.measurementSource !== before.measurementSource.trim()) changed.measurementSource = next.measurementSource;
        if (Object.keys(changed).length === 1) {
          setFormMessage("Change at least one field.");
          return;
        }
        await update.mutateAsync({ projectId, kpiId: kpi.id, input: changed, idempotencyKey: session.idempotencyKey });
      }
    } catch (caught) {
      const failure = timelineWriteError(caught, FORBIDDEN_MESSAGE);
      if (failure.kind === "conflict") {
        const fresh = (await reloadPlan())?.progress;
        const freshKpi =
          fresh?.reportingMode === "retainer" ? fresh.periodKpis.find((candidate) => candidate.id === kpi?.id) : undefined;
        restart(freshKpi?.version ?? kpi?.version ?? 1);
        // The edit compares against the version just loaded; typed values stay.
        if (freshKpi !== undefined) setInitial(valuesOf(freshKpi));
        setReloaded(true);
      } else if (failure.kind === "fields") {
        const mapped: Partial<Record<KpiField, string>> = {};
        let other: string | null = null;
        for (const [field, message] of Object.entries(failure.fields)) {
          if (field in values) mapped[field as KpiField] = message;
          else other ??= message;
        }
        setFieldErrors(mapped);
        setFormMessage(other ?? (Object.keys(mapped).length === 0 ? failure.message : null));
      } else {
        setError(failure);
      }
      return;
    }
    toast.success(kpi === null ? `KPI ${next.name} added.` : `KPI ${next.name} saved.`);
    onSaved(next.name);
  }

  const field = (name: KpiField, label: string, props: { type?: string; inputMode?: "decimal"; maxLength?: number } = {}) => (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={`${ids}-${name}`}>{label}</Label>
      <Input
        id={`${ids}-${name}`}
        value={values[name]}
        disabled={pending}
        aria-invalid={fieldErrors[name] ? true : undefined}
        aria-describedby={fieldErrors[name] ? `${ids}-${name}-error` : undefined}
        onChange={(event) => change(name, event.target.value)}
        className={DIALOG_FIELD}
        {...props}
      />
      <FieldError id={`${ids}-${name}-error`} message={fieldErrors[name]} />
    </div>
  );

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <div data-slot="timeline-dialog-body" className={`${DIALOG_BODY} gap-4`}>
        {field("name", "KPI name", { maxLength: PERIOD_KPI_NAME_MAX_LENGTH })}
        <div className="grid gap-4 md:grid-cols-2">
          {field("periodStart", "Period start", { type: "date" })}
          {field("periodEnd", "Period end", { type: "date" })}
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {field("target", "Target", { inputMode: "decimal" })}
          {field("actual", "Actual (optional)", { inputMode: "decimal" })}
          {field("unit", "Unit (optional)", { maxLength: PERIOD_KPI_UNIT_MAX_LENGTH })}
        </div>
        {field("measurementSource", "Measurement source (optional)", { maxLength: PERIOD_KPI_SOURCE_MAX_LENGTH })}
      </div>
      {/* Seven stacked fields fill a phone screen, so the rule shows below 768 px only; from `md` the form is short. */}
      <div
        data-slot="timeline-dialog-pinned"
        className="flex flex-col gap-4 max-md:-mx-6 max-md:border-t max-md:border-border max-md:px-6 max-md:pt-4"
      >
        {formMessage !== null ? (
          <p role="alert" data-slot="field-error" className="text-danger-text">
            {formMessage}
          </p>
        ) : null}
        <WriteErrorAlert error={error} reloaded={reloaded} />
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" className={DIALOG_BUTTON} disabled={pending}>
            {pending ? "Saving…" : kpi === null ? "Add KPI" : "Save KPI"}
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}
