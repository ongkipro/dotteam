import { PROJECT_SEARCH_MAX_LENGTH } from "@dotteam/shared/contracts/projects";
import type { TeamListItem } from "@dotteam/shared/contracts/teams";
import { ChevronDown, ListFilter, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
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
import { useProjectSummary } from "../../api/projects";
import {
  ANY_VALUE,
  appliedFilters,
  hasActiveFilters,
  HEALTH_OPTIONS,
  healthFrom,
  LIFECYCLE_OPTIONS,
  lifecycleFrom,
  needsOwnerFrom,
  ownershipValue,
  OWNERSHIP_OPTIONS,
  teamFilterLabel,
  type DirectoryFilterPatch,
  type DirectoryFilters,
  type FilterOption,
} from "./directory-filters";

// UI-02 search and filters. Wide screens: a search field and one filter chip
// per field (a menu each). Below 768 px: the search field and a Filters button
// that opens a bottom sheet, with the applied filters as removable chips.
// Every change goes straight to the URL (live: the filters are cheap).
// Health (TASK-092) filters by the effective live health the Worker computes.

const SEARCH_DEBOUNCE_MS = 250;

/** Why a Health filter never lists completed or canceled projects (they have no live health). */
const HEALTH_NOTE = "Completed and canceled projects have no live health.";

export interface DirectoryToolbarProps {
  filters: DirectoryFilters;
  onChange: (patch: DirectoryFilterPatch) => void;
  onReset: () => void;
  /** Off while the filtered-empty state shows its own Reset filters, so the page has one. */
  showReset: boolean;
  /** Every team, once the complete list loaded. */
  teams: readonly TeamListItem[] | undefined;
  teamsFailed: boolean;
  mobile: boolean;
}

function SearchField({
  value,
  onSearch,
  className,
}: {
  value: string | undefined;
  onSearch: (q: string | undefined) => void;
  className?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value ?? "");
  // The last value this field wrote to the URL; any other URL value (Back,
  // reset, a link) replaces the draft.
  const written = useRef(value ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const fromUrl = value ?? "";
    if (fromUrl !== written.current) {
      written.current = fromUrl;
      setDraft(fromUrl);
    }
  }, [value]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  function change(next: string) {
    setDraft(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const q = next.trim() === "" ? "" : next;
      written.current = q;
      onSearch(q === "" ? undefined : q);
    }, SEARCH_DEBOUNCE_MS);
  }

  return (
    <div className={cn("relative", className)}>
      <label htmlFor={id} className="sr-only">
        Search projects by name
      </label>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
      />
      <Input
        id={id}
        type="search"
        value={draft}
        maxLength={PROJECT_SEARCH_MAX_LENGTH}
        placeholder="Search by name"
        autoComplete="off"
        onChange={(event) => change(event.target.value)}
        className="h-11 ps-9 md:h-9"
      />
    </div>
  );
}

/** One wide-screen filter chip: a menu of "any" plus the field's options. */
function FilterMenu({
  field,
  anyLabel,
  value,
  valueLabel,
  options,
  emptyNote,
  onSelect,
}: {
  field: string;
  anyLabel: string;
  value: string | undefined;
  valueLabel: string | undefined;
  options: readonly FilterOption<string>[];
  /** A note under the options: why they are unavailable, or what the filter leaves out. */
  emptyNote?: string;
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
            "max-w-64 font-normal",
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
        {emptyNote ? <p className="px-2 py-1.5 text-sm text-text-secondary">{emptyNote}</p> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A group of radio choices in the mobile filter sheet (44 px rows). */
function RadioChoices({
  legend,
  name,
  anyLabel,
  value,
  options,
  note,
  onSelect,
}: {
  legend: string;
  name: string;
  anyLabel: string;
  value: string | undefined;
  options: readonly FilterOption<string>[];
  note?: string;
  onSelect: (value: string | undefined) => void;
}) {
  const choices = [{ value: ANY_VALUE, label: anyLabel }, ...options];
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
      {note ? <p className="text-sm text-text-secondary">{note}</p> : null}
    </fieldset>
  );
}

function teamOptions(teams: readonly TeamListItem[] | undefined): FilterOption<string>[] {
  return (teams ?? []).map((team) => ({ value: team.id, label: team.name }));
}

function teamNote(teams: readonly TeamListItem[] | undefined, failed: boolean): string | undefined {
  if (failed) return "Teams could not be loaded.";
  if (teams === undefined) return "Loading teams…";
  return teams.length === 0 ? "No teams yet." : undefined;
}

function ResetButton({ onReset, className }: { onReset: () => void; className?: string }) {
  return (
    <Button type="button" variant="ghost" size="sm" onClick={onReset} className={className}>
      Reset filters
    </Button>
  );
}

/** `archived=include` in the URL adds archived projects to the list and the total. */
function IncludeArchived({
  filters,
  onChange,
  className,
}: Pick<DirectoryToolbarProps, "filters" | "onChange"> & { className?: string }) {
  return (
    <label className={cn("flex items-center gap-2 text-foreground", className)}>
      <input
        type="checkbox"
        checked={filters.archived === "include"}
        onChange={(event) => onChange({ archived: event.target.checked ? "include" : undefined })}
        className="size-4 accent-brand"
      />
      Include archived
    </label>
  );
}

/** Total of the unfiltered list; the summary counts no other filter, so a narrowed list shows none. */
function ProjectTotal({ filters, total }: Pick<DirectoryToolbarProps, "filters"> & { total: number | undefined }) {
  if (total === undefined || hasActiveFilters(filters)) return null;
  return (
    <p data-slot="project-total" className="text-sm text-text-secondary tabular-nums">
      {total === 1 ? "1 project" : `${total} projects`}
      {filters.archived ? ", archived included" : ""}
    </p>
  );
}

function MobileFilterSheet({
  filters,
  onChange,
  onReset,
  teams,
  teamsFailed,
  trigger,
}: Omit<DirectoryToolbarProps, "mobile"> & { trigger: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{trigger}</SheetTrigger>
      <SheetContent
        side="bottom"
        className="max-h-[85dvh] gap-0 [&>button:last-child]:inset-e-2 [&>button:last-child]:top-3 [&>button:last-child]:rounded-md [&>button:last-child]:p-2.5"
      >
        <SheetHeader className="border-b border-border pe-14">
          <SheetTitle className="text-lg">Filter projects</SheetTitle>
          <SheetDescription className="text-text-secondary">Changes apply right away.</SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto p-4">
          <RadioChoices
            legend="Lifecycle"
            name="lifecycle"
            anyLabel="Any lifecycle"
            value={filters.lifecycle}
            options={LIFECYCLE_OPTIONS}
            onSelect={(lifecycle) => onChange({ lifecycle: lifecycleFrom(lifecycle) })}
          />
          <RadioChoices
            legend="Health"
            name="health"
            anyLabel="Any health"
            value={filters.health}
            options={HEALTH_OPTIONS}
            note={HEALTH_NOTE}
            onSelect={(health) => onChange({ health: healthFrom(health) })}
          />
          <RadioChoices
            legend="Team"
            name="teamId"
            anyLabel="Any team"
            value={filters.teamId}
            options={teamOptions(teams)}
            note={teamNote(teams, teamsFailed)}
            onSelect={(teamId) => onChange({ teamId })}
          />
          <RadioChoices
            legend="Ownership"
            name="ownership"
            anyLabel="Any ownership"
            value={ownershipValue(filters.needsOwner)}
            options={OWNERSHIP_OPTIONS}
            onSelect={(ownership) => onChange({ needsOwner: needsOwnerFrom(ownership ?? ANY_VALUE) })}
          />
          <IncludeArchived filters={filters} onChange={onChange} className="min-h-11 gap-3 px-1 text-base" />
        </div>
        <SheetFooter className="flex-row border-t border-border">
          {hasActiveFilters(filters) ? <ResetButton onReset={onReset} className="h-11 flex-1" /> : null}
          <Button type="button" className="h-11 flex-1" onClick={() => setOpen(false)}>
            Show projects
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function DirectoryToolbar(props: DirectoryToolbarProps) {
  const { filters, onChange, onReset, showReset, teams, teamsFailed, mobile } = props;
  // Read here, not in a layout branch, so a resize does not ask again.
  const total = useProjectSummary(filters.archived).data?.total;
  const search = (
    <SearchField
      value={filters.q}
      onSearch={(q) => onChange({ q })}
      className={mobile ? "min-w-0 flex-1" : "w-full max-w-xs"}
    />
  );

  if (mobile) {
    const applied = appliedFilters(filters, teams);
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          {search}
          <MobileFilterSheet
            {...props}
            trigger={
              <Button type="button" variant="outline" className="h-11 shrink-0">
                <ListFilter aria-hidden="true" />
                Filters{applied.length > 0 ? ` (${applied.length})` : ""}
              </Button>
            }
          />
        </div>
        {applied.length > 0 ? (
          <ul aria-label="Applied filters" className="flex flex-wrap items-center gap-2">
            {applied.map((filter) => (
              <li key={filter.key}>
                <Button
                  type="button"
                  variant="outline"
                  aria-label={`Remove filter ${filter.group}: ${filter.label}`}
                  onClick={() => onChange({ [filter.key]: undefined })}
                  className="h-11 max-w-full border-brand bg-soft-indigo font-normal text-brand hover:bg-soft-indigo hover:text-brand-hover"
                >
                  <span className="truncate">
                    {filter.group}: <span className="font-medium">{filter.label}</span>
                  </span>
                  <X aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <ProjectTotal filters={filters} total={total} />
      </div>
    );
  }

  return (
    <div role="group" aria-label="Filter projects" className="flex flex-wrap items-center gap-2">
      {search}
      <FilterMenu
        field="Lifecycle"
        anyLabel="Any lifecycle"
        value={filters.lifecycle}
        valueLabel={LIFECYCLE_OPTIONS.find((option) => option.value === filters.lifecycle)?.label}
        options={LIFECYCLE_OPTIONS}
        onSelect={(lifecycle) => onChange({ lifecycle: lifecycleFrom(lifecycle) })}
      />
      <FilterMenu
        field="Health"
        anyLabel="Any health"
        value={filters.health}
        valueLabel={HEALTH_OPTIONS.find((option) => option.value === filters.health)?.label}
        options={HEALTH_OPTIONS}
        emptyNote={HEALTH_NOTE}
        onSelect={(health) => onChange({ health: healthFrom(health) })}
      />
      <FilterMenu
        field="Team"
        anyLabel="Any team"
        value={filters.teamId}
        valueLabel={filters.teamId ? teamFilterLabel(filters.teamId, teams) : undefined}
        options={teamOptions(teams)}
        emptyNote={teamNote(teams, teamsFailed)}
        onSelect={(teamId) => onChange({ teamId })}
      />
      <FilterMenu
        field="Ownership"
        anyLabel="Any ownership"
        value={ownershipValue(filters.needsOwner)}
        valueLabel={OWNERSHIP_OPTIONS.find((option) => option.value === ownershipValue(filters.needsOwner))?.label}
        options={OWNERSHIP_OPTIONS}
        onSelect={(ownership) => onChange({ needsOwner: needsOwnerFrom(ownership ?? ANY_VALUE) })}
      />
      <IncludeArchived filters={filters} onChange={onChange} className="min-h-9 px-1 text-sm" />
      {showReset && hasActiveFilters(filters) ? <ResetButton onReset={onReset} /> : null}
      <ProjectTotal filters={filters} total={total} />
    </div>
  );
}
