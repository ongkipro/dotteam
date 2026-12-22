import type { TaskPerson } from "@dotteam/shared/contracts/tasks";
import { TASK_SEARCH_MAX_LENGTH } from "@dotteam/shared/contracts/tasks";
import { ChevronDown, Columns3, List, Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  hasActiveFilters,
  PRIORITY_OPTIONS,
  priorityFrom,
  STATUS_OPTIONS,
  statusFrom,
  type FilterOption,
  type ProjectTasksSearchPatch,
  type TaskFilterSearch,
  type TaskView,
} from "./project-tasks-search";

// Search, filters and view switch of the project Tasks tab. Every change
// goes straight to the URL (the route replaces the history entry). The
// status filter belongs to the list; on the board the columns are the
// statuses, so it is not offered there (it stays in the URL for the list).

const SEARCH_DEBOUNCE_MS = 250;
const ANY_VALUE = "any";

function SearchField({ value, onSearch }: { value: string | undefined; onSearch: (q: string | undefined) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(value ?? "");
  // The last value this field wrote to the URL; any other URL value (Back,
  // reset) replaces the draft.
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
    <div className="relative w-full md:max-w-xs">
      <label htmlFor={id} className="sr-only">
        Search tasks by title
      </label>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
      />
      <Input
        id={id}
        type="search"
        value={draft}
        maxLength={TASK_SEARCH_MAX_LENGTH}
        placeholder="Search by title"
        autoComplete="off"
        onChange={(event) => change(event.target.value)}
        className="h-11 ps-9 md:h-9"
      />
    </div>
  );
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
  options: readonly FilterOption<string>[];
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
            "h-11 max-w-64 font-normal md:h-8",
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

/** Label of the chosen assignee; an id the people list does not hold stays honest. */
function assigneeLabel(id: string, people: readonly TaskPerson[] | undefined): string {
  if (people === undefined) return "Loading…";
  const person = people.find((candidate) => candidate.id === id);
  return person === undefined ? "Unknown person" : personName(person.name);
}

export interface TasksToolbarProps {
  search: TaskFilterSearch;
  onChange: (patch: ProjectTasksSearchPatch) => void;
  onReset: () => void;
  /** Off while the filtered-empty state shows its own Reset filters. */
  showReset: boolean;
  /** Everyone who can be assignee on the project, once every page loaded. */
  people: readonly TaskPerson[] | undefined;
  peopleFailed: boolean;
  /** The view shown; `null` below 1024 px, where only the list exists. */
  view: TaskView | null;
  onViewChange: (view: TaskView) => void;
  showCanceled: boolean;
  onShowCanceledChange: (show: boolean) => void;
}

export function TasksToolbar({
  search,
  onChange,
  onReset,
  showReset,
  people,
  peopleFailed,
  view,
  onViewChange,
  showCanceled,
  onShowCanceledChange,
}: TasksToolbarProps) {
  const board = view === "board";
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      {/* The filter group takes the row's free width (`lg:flex-1`): sized to its
          content instead, the 320 px search field would claim the group's whole
          width and push `Priority: Any` onto a second row at 1366 px. */}
      <div role="group" aria-label="Filter tasks" className="flex min-w-0 flex-wrap items-center gap-2 lg:flex-1">
        <SearchField value={search.q} onSearch={(q) => onChange({ q })} />
        {board ? null : (
          <FilterMenu
            field="Status"
            anyLabel="Any status"
            value={search.status}
            valueLabel={STATUS_OPTIONS.find((option) => option.value === search.status)?.label}
            options={STATUS_OPTIONS}
            onSelect={(status) => onChange({ status: statusFrom(status) })}
          />
        )}
        <FilterMenu
          field="Assignee"
          anyLabel="Anyone"
          value={search.assignee}
          valueLabel={search.assignee ? assigneeLabel(search.assignee, people) : undefined}
          options={(people ?? []).map((person) => ({ value: person.id, label: personName(person.name) }))}
          note={peopleFailed ? "People could not be loaded." : people === undefined ? "Loading people…" : undefined}
          onSelect={(assignee) => onChange({ assignee })}
        />
        <FilterMenu
          field="Priority"
          anyLabel="Any priority"
          value={search.priority === undefined ? undefined : `${search.priority}`}
          valueLabel={PRIORITY_OPTIONS.find((option) => option.value === `${search.priority}`)?.label}
          options={PRIORITY_OPTIONS}
          onSelect={(priority) => onChange({ priority: priorityFrom(priority) })}
        />
        {showReset && hasActiveFilters(search) ? (
          <Button type="button" variant="ghost" size="sm" className="h-11 md:h-8" onClick={onReset}>
            Reset filters
          </Button>
        ) : null}
      </div>
      {view === null ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {board ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-pressed={showCanceled}
              data-show-canceled={showCanceled ? "true" : "false"}
              onClick={() => onShowCanceledChange(!showCanceled)}
              className={cn("h-8 font-normal", showCanceled && "border-brand text-brand hover:text-brand-hover")}
            >
              Show canceled
            </Button>
          ) : null}
          <div role="group" aria-label="View" className="inline-flex rounded-md border border-border p-0.5">
            {(
              [
                { value: "list", label: "List", Icon: List },
                { value: "board", label: "Board", Icon: Columns3 },
              ] as const
            ).map(({ value, label, Icon }) => (
              <Button
                key={value}
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={view === value}
                data-view-option={value}
                onClick={() => onViewChange(value)}
                className={cn(
                  "h-8 rounded-sm font-normal text-text-secondary",
                  view === value && "bg-soft-indigo font-medium text-brand hover:bg-soft-indigo hover:text-brand",
                )}
              >
                <Icon aria-hidden="true" />
                {label}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
