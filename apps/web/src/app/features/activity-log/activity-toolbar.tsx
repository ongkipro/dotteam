import {
  ACTIVITY_TRANSPORTS,
  type ActivityListQuery,
  type ActivityResourceType,
  type ActivityTransport,
} from "@dotteam/shared/contracts/activity";
import { ChevronDown, ListFilter, X } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import {
  ACTIVITY_RESOURCE_LABELS,
  ACTIVITY_TRANSPORT_LABELS,
  activityDateProblem,
  appliedActivityFilters,
  hasActiveActivityFilters,
  isActivityFilterDate,
  resourceTypesForRole,
  type ActivityRole,
} from "./activity-logic";

// Filter toolbar for Settings > Activity (`ui.activity-log`, TASK-131).
// Filters (source, record type, inclusive WIB date range) live in the URL so
// they survive refresh and browser Back. Desktop controls share one 36 px
// height (`h-9`); Clear filters resets rejected date drafts too.

const ANY_VALUE = "any";
const DATE_ORDER_MESSAGE = "Choose an end date on or after the start date.";

export interface ActivityToolbarProps {
  role: ActivityRole;
  filters: ActivityListQuery;
  resetVersion: number;
  onChange: (patch: Partial<ActivityListQuery>) => void;
  onClear: () => void;
  /** Hidden when the filtered-empty state shows its own Clear filters button. */
  showClear: boolean;
  mobile: boolean;
}

interface FilterOption {
  value: string;
  label: string;
}

function FilterMenu({
  field,
  anyLabel,
  value,
  valueLabel,
  options,
  onSelect,
}: {
  field: string;
  anyLabel: string;
  value: string | undefined;
  valueLabel: string | undefined;
  options: readonly FilterOption[];
  onSelect: (value: string | undefined) => void;
}) {
  const active = value !== undefined;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          data-filter-chip={field}
          data-active={active ? "true" : undefined}
          className={cn(
            "h-9 max-w-64 px-3 font-normal",
            active && "border-brand bg-soft-indigo text-brand hover:bg-soft-indigo hover:text-brand-hover",
          )}
        >
          <span className="truncate">
            {field}: <span className="font-medium">{valueLabel ?? "Any"}</span>
          </span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 min-w-52 overflow-y-auto">
        <DropdownMenuRadioGroup
          value={value ?? ANY_VALUE}
          onValueChange={(next) => onSelect(next === ANY_VALUE ? undefined : next)}
        >
          <DropdownMenuRadioItem value={ANY_VALUE}>{anyLabel}</DropdownMenuRadioItem>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RadioChoices({
  legend,
  name,
  anyLabel,
  value,
  options,
  onSelect,
}: {
  legend: string;
  name: string;
  anyLabel: string;
  value: string | undefined;
  options: readonly FilterOption[];
  onSelect: (value: string | undefined) => void;
}) {
  const choices: FilterOption[] = [{ value: ANY_VALUE, label: anyLabel }, ...options];
  return (
    <fieldset className="grid gap-1">
      <legend className="pb-1 text-sm font-semibold text-foreground">{legend}</legend>
      {choices.map((choice) => (
        <label
          key={choice.value}
          className="flex min-h-11 items-center gap-3 rounded-md px-1 text-base text-foreground"
        >
          <input
            type="radio"
            name={name}
            value={choice.value}
            checked={(value ?? ANY_VALUE) === choice.value}
            onChange={() => onSelect(choice.value === ANY_VALUE ? undefined : choice.value)}
            className="size-4 accent-brand"
          />
          {choice.label}
        </label>
      ))}
    </fieldset>
  );
}

function AppliedChips({
  filters,
  onChange,
  onClear,
  showClear,
  mobile,
}: Pick<ActivityToolbarProps, "filters" | "onChange" | "onClear" | "showClear" | "mobile">) {
  const applied = appliedActivityFilters(filters);
  if (applied.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ul aria-label="Applied filters" className="flex flex-wrap items-center gap-2">
        {applied.map((chip) => (
          <li key={chip.key}>
            <Button
              type="button"
              variant="outline"
              aria-label={`Remove filter ${chip.group}: ${chip.label}`}
              onClick={() => onChange({ [chip.key]: undefined })}
              className={cn(
                "max-w-full border-border bg-surface px-3 font-normal text-text-secondary",
                mobile ? "h-11" : "h-9",
              )}
            >
              <span className="truncate">
                {chip.group}: <span className="font-medium">{chip.label}</span>
              </span>
              <X aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      {showClear ? (
        <Button
          type="button"
          variant="ghost"
          onClick={onClear}
          className={mobile ? "h-11" : "h-9"}
        >
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}

function useDateRangeDraft(
  filters: ActivityListQuery,
  onChange: (patch: Partial<ActivityListQuery>) => void,
  resetVersion: number,
) {
  const [fromDraft, setFromDraft] = useState(filters.from ?? "");
  const [toDraft, setToDraft] = useState(filters.to ?? "");
  const [dateError, setDateError] = useState<string | null>(null);

  useEffect(() => {
    setFromDraft(filters.from ?? "");
    setToDraft(filters.to ?? "");
    setDateError(null);
  }, [filters.from, filters.to, resetVersion]);

  function applyRange(nextFrom: string, nextTo: string, edited: "from" | "to") {
    setFromDraft(nextFrom);
    setToDraft(nextTo);
    const validFrom =
      nextFrom === "" ? undefined : isActivityFilterDate(nextFrom) ? nextFrom : null;
    const validTo = nextTo === "" ? undefined : isActivityFilterDate(nextTo) ? nextTo : null;
    if (validFrom === null || validTo === null) {
      setDateError(
        activityDateProblem(nextFrom, edited === "from") ?? activityDateProblem(nextTo, edited === "to"),
      );
      return;
    }
    if (validFrom !== undefined && validTo !== undefined && validFrom > validTo) {
      setDateError(DATE_ORDER_MESSAGE);
      return;
    }
    setDateError(null);
    onChange({ from: validFrom, to: validTo });
  }

  /** Leaving a field ends the typing, so a year such as `0202` is reported then. */
  function reportDateProblem() {
    const problem = activityDateProblem(fromDraft) ?? activityDateProblem(toDraft);
    if (problem !== null) setDateError(problem);
  }

  const wrongOrder = dateError === DATE_ORDER_MESSAGE;
  return {
    fromDraft,
    toDraft,
    dateError,
    fromInvalid: wrongOrder || (dateError !== null && activityDateProblem(fromDraft) !== null),
    toInvalid: wrongOrder || (dateError !== null && activityDateProblem(toDraft) !== null),
    reportDateProblem,
    hasDraft: fromDraft !== "" || toDraft !== "" || dateError !== null,
    setFrom: (value: string) => applyRange(value, toDraft, "from"),
    setTo: (value: string) => applyRange(fromDraft, value, "to"),
  };
}

function MobileFilterSheet({
  role,
  filters,
  resetVersion,
  onChange,
  onClear,
  transportOptions,
  resourceOptions,
  trigger,
}: {
  role: ActivityRole;
  filters: ActivityListQuery;
  resetVersion: number;
  onChange: (patch: Partial<ActivityListQuery>) => void;
  onClear: () => void;
  transportOptions: readonly FilterOption[];
  resourceOptions: readonly FilterOption[];
  trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const fromId = useId();
  const toId = useId();
  const errorId = useId();
  const range = useDateRangeDraft(filters, onChange, resetVersion);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{trigger}</SheetTrigger>
      <SheetContent side="bottom" className="max-h-[85dvh] gap-0">
        <SheetHeader className="border-b border-border pe-14">
          <SheetTitle className="text-lg">Filter activity</SheetTitle>
          <SheetDescription className="text-text-secondary">
            {role === "owner" ? "Dates are in WIB." : "Dates are in WIB. Project records only."}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto p-4">
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor={fromId}>From date (WIB)</Label>
              <Input
                id={fromId}
                type="date"
                value={range.fromDraft}
                aria-invalid={range.fromInvalid || undefined}
                aria-describedby={range.fromInvalid ? errorId : undefined}
                onChange={(event) => range.setFrom(event.target.value)}
                onBlur={range.reportDateProblem}
                className="h-11 text-base tabular-nums"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={toId}>To date (WIB)</Label>
              <Input
                id={toId}
                type="date"
                value={range.toDraft}
                aria-invalid={range.toInvalid || undefined}
                aria-describedby={range.toInvalid ? errorId : undefined}
                onChange={(event) => range.setTo(event.target.value)}
                onBlur={range.reportDateProblem}
                className="h-11 text-base tabular-nums"
              />
            </div>
            {range.dateError ? (
              <p id={errorId} role="alert" className="text-sm text-danger-text">
                {range.dateError}
              </p>
            ) : null}
          </div>
          <RadioChoices
            legend="Source"
            name="activity-transport"
            anyLabel="Any source"
            value={filters.transport}
            options={transportOptions}
            onSelect={(transport) => onChange({ transport: transport as ActivityTransport | undefined })}
          />
          <RadioChoices
            legend="Record type"
            name="activity-resource-type"
            anyLabel="Any record type"
            value={filters.resourceType}
            options={resourceOptions}
            onSelect={(resourceType) =>
              onChange({ resourceType: resourceType as ActivityResourceType | undefined })
            }
          />
        </div>
        <SheetFooter className="flex-row border-t border-border">
          {hasActiveActivityFilters(filters) || range.hasDraft ? (
            <Button type="button" variant="ghost" className="h-11 flex-1" onClick={onClear}>
              Clear filters
            </Button>
          ) : null}
          <Button type="button" variant="outline" className="h-11 flex-1" onClick={() => setOpen(false)}>
            Show activity
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function ActivityToolbar({
  role,
  filters,
  resetVersion,
  onChange,
  onClear,
  showClear,
  mobile,
}: ActivityToolbarProps) {
  const fromId = useId();
  const toId = useId();
  const errorId = useId();
  const range = useDateRangeDraft(filters, onChange, resetVersion);

  const transportOptions: FilterOption[] = ACTIVITY_TRANSPORTS.map((transport) => ({
    value: transport,
    label: ACTIVITY_TRANSPORT_LABELS[transport],
  }));
  const resourceOptions: FilterOption[] = resourceTypesForRole(role).map((resourceType) => ({
    value: resourceType,
    label: ACTIVITY_RESOURCE_LABELS[resourceType],
  }));

  if (mobile) {
    const appliedCount = appliedActivityFilters(filters).length;
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <MobileFilterSheet
            role={role}
            filters={filters}
            resetVersion={resetVersion}
            onChange={onChange}
            onClear={onClear}
            transportOptions={transportOptions}
            resourceOptions={resourceOptions}
            trigger={
              <Button type="button" variant="outline" className="h-11">
                <ListFilter aria-hidden="true" />
                Filters{appliedCount > 0 ? ` (${appliedCount})` : ""}
              </Button>
            }
          />
        </div>
        <AppliedChips
          filters={filters}
          onChange={onChange}
          onClear={onClear}
          showClear={showClear}
          mobile
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div role="group" aria-label="Filter activity" className="flex flex-wrap items-center gap-2">
        <FilterMenu
          field="Source"
          anyLabel="Any source"
          value={filters.transport}
          valueLabel={filters.transport ? ACTIVITY_TRANSPORT_LABELS[filters.transport] : undefined}
          options={transportOptions}
          onSelect={(transport) => onChange({ transport: transport as ActivityTransport | undefined })}
        />
        <FilterMenu
          field="Record type"
          anyLabel="Any record type"
          value={filters.resourceType}
          valueLabel={
            filters.resourceType ? ACTIVITY_RESOURCE_LABELS[filters.resourceType] : undefined
          }
          options={resourceOptions}
          onSelect={(resourceType) =>
            onChange({ resourceType: resourceType as ActivityResourceType | undefined })
          }
        />
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Label htmlFor={fromId} className="text-sm font-normal text-text-secondary">
              From
            </Label>
            <Input
              id={fromId}
              type="date"
              aria-label="From date (WIB)"
              value={range.fromDraft}
              aria-invalid={range.fromInvalid || undefined}
              aria-describedby={range.fromInvalid ? errorId : undefined}
              onChange={(event) => range.setFrom(event.target.value)}
              onBlur={range.reportDateProblem}
              className="h-9 w-auto tabular-nums"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <Label htmlFor={toId} className="text-sm font-normal text-text-secondary">
              To
            </Label>
            <Input
              id={toId}
              type="date"
              aria-label="To date (WIB)"
              value={range.toDraft}
              aria-invalid={range.toInvalid || undefined}
              aria-describedby={range.toInvalid ? errorId : undefined}
              onChange={(event) => range.setTo(event.target.value)}
              onBlur={range.reportDateProblem}
              className="h-9 w-auto tabular-nums"
            />
          </div>
        </div>
        {showClear && range.dateError !== null && !hasActiveActivityFilters(filters) ? (
          <Button type="button" variant="ghost" onClick={onClear} className="h-9">
            Clear filters
          </Button>
        ) : null}
      </div>
      {range.dateError ? (
        <p id={errorId} role="alert" className="text-sm text-danger-text">
          {range.dateError}
        </p>
      ) : null}
      <AppliedChips
        filters={filters}
        onChange={onChange}
        onClear={onClear}
        showClear={showClear}
        mobile={false}
      />
    </div>
  );
}
