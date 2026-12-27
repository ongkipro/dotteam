import { CalendarDays, CalendarRange as CalendarRangeIcon, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { CalendarView } from "./calendar-search";

// Calendar toolbar (`ui.calendar`, TASK-088): previous / Today / next period
// with the period title and its zone, the Month / Week view, and the team and
// project filters as menu chips (the UI-02 and Tasks tab pattern). Team
// options are the teams the reader may open (`B03-L2-01a`); project options
// are the visible projects, narrowed to the chosen team.

/** Radix radio value standing for "no filter" (a radio item needs a non-empty value). */
const ANY_VALUE = "__any__";

export interface CalendarFilterOption {
  value: string;
  label: string;
}

function FilterMenu({
  field,
  anyLabel,
  value,
  valueLabel,
  options,
  note,
  onSelect,
}: {
  field: string;
  anyLabel: string;
  value: string | undefined;
  valueLabel: string | undefined;
  options: readonly CalendarFilterOption[];
  note?: string;
  onSelect: (value: string | undefined) => void;
}) {
  const active = value !== undefined;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          data-filter-chip={field}
          data-active={active ? "true" : undefined}
          className={cn(
            "h-11 max-w-full min-w-0 font-normal md:h-8 md:max-w-64",
            active && "border-brand bg-soft-indigo text-brand hover:bg-soft-indigo hover:text-brand-hover",
          )}
        >
          <span className="truncate">
            {field}: <span className="font-medium">{valueLabel ?? "Any"}</span>
          </span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 min-w-48">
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
        {note ? <p className="px-2 py-1.5 text-sm text-text-secondary">{note}</p> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Label of a chosen filter value; an id the options do not hold stays honest. */
function optionLabel(
  value: string | undefined,
  options: readonly CalendarFilterOption[] | undefined,
  unknownLabel: string,
): string | undefined {
  if (value === undefined) return undefined;
  if (options === undefined) return "Loading…";
  return options.find((option) => option.value === value)?.label ?? unknownLabel;
}

export interface CalendarToolbarProps {
  view: CalendarView;
  periodTitle: string;
  previousDisabled?: boolean;
  nextDisabled?: boolean;
  onPrevious: () => void;
  onToday: () => void;
  onNext: () => void;
  onViewChange: (view: CalendarView) => void;
  teamId: string | undefined;
  projectId: string | undefined;
  teams: readonly CalendarFilterOption[] | undefined;
  teamsFailed: boolean;
  projects: readonly CalendarFilterOption[] | undefined;
  projectsFailed: boolean;
  onTeamChange: (teamId: string | undefined) => void;
  onProjectChange: (projectId: string | undefined) => void;
  /** Off while the filtered-empty state shows its own Reset filters. */
  showReset: boolean;
  onReset: () => void;
}

export function CalendarToolbar(props: CalendarToolbarProps) {
  const { view } = props;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Period" className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={view === "month" ? "Previous month" : "Previous week"}
            disabled={props.previousDisabled}
            onClick={props.onPrevious}
            className="size-11 md:size-9"
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button type="button" variant="outline" onClick={props.onToday} className="h-11 md:h-9">
            Today
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={view === "month" ? "Next month" : "Next week"}
            disabled={props.nextDisabled}
            onClick={props.onNext}
            className="size-11 md:size-9"
          >
            <ChevronRight aria-hidden="true" />
          </Button>
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 ps-1">
            <span data-slot="calendar-period" aria-live="polite" className="text-base font-semibold text-foreground">
              {props.periodTitle}
            </span>
            <span data-slot="calendar-zone" className="text-sm text-text-secondary">
              WIB (Asia/Jakarta)
            </span>
          </p>
        </div>
        <div role="group" aria-label="View" className="inline-flex rounded-md border border-border p-0.5">
          {(
            [
              { value: "month", label: "Month", Icon: CalendarDays },
              { value: "week", label: "Week", Icon: CalendarRangeIcon },
            ] as const
          ).map(({ value, label, Icon }) => (
            <Button
              key={value}
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={view === value}
              data-view-option={value}
              onClick={() => props.onViewChange(value)}
              className={cn(
                "h-11 rounded-sm font-normal text-text-secondary md:h-8",
                view === value && "bg-soft-indigo font-medium text-brand hover:bg-soft-indigo hover:text-brand",
              )}
            >
              <Icon aria-hidden="true" />
              {label}
            </Button>
          ))}
        </div>
      </div>
      <div role="group" aria-label="Filter calendar" className="flex min-w-0 flex-wrap items-center gap-2">
        <FilterMenu
          field="Team"
          anyLabel="All teams"
          value={props.teamId}
          valueLabel={optionLabel(props.teamId, props.teams, "Unknown team")}
          options={props.teams ?? []}
          note={props.teamsFailed ? "Teams could not be loaded." : props.teams === undefined ? "Loading teams…" : undefined}
          onSelect={props.onTeamChange}
        />
        <FilterMenu
          field="Project"
          anyLabel="All projects"
          value={props.projectId}
          valueLabel={optionLabel(props.projectId, props.projects, "Unknown project")}
          options={props.projects ?? []}
          note={
            props.projectsFailed
              ? "Projects could not be loaded."
              : props.projects === undefined
                ? "Loading projects…"
                : props.projects.length === 0
                  ? "No projects to choose."
                  : undefined
          }
          onSelect={props.onProjectChange}
        />
        {props.showReset && (props.teamId !== undefined || props.projectId !== undefined) ? (
          <Button type="button" variant="ghost" size="sm" className="h-11 md:h-8" onClick={props.onReset}>
            Reset filters
          </Button>
        ) : null}
      </div>
    </div>
  );
}
