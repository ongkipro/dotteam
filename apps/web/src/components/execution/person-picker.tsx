import type { TaskPerson } from "@dotteam/shared/contracts/tasks";
import { ChevronsUpDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useProjectPeople } from "../../app/api/tasks";
import {
  filterPeople,
  PERSON_PICKER_CLOSED,
  personPickerAfterInput,
  personPickerKey,
  type PersonPickerState,
} from "./logic/person-picker";
import { personName } from "./logic/task-labels";

// Keyboard-operable person combobox (`ui.execution-kit`, WAI-ARIA APG
// editable combobox with list autocomplete) over the project people endpoint
// (`GET /api/v1/projects/:projectId/people`: active members who see the
// project, names only). Every page is followed while the picker is mounted,
// so a search never misses a person on a later page. The keyboard model is
// `personPickerKey` in `logic/person-picker.ts`; focus stays in the input.

export interface PersonPickerProps {
  projectId: string;
  /** Visible label and accessible name of the combobox. */
  label: string;
  onSelect: (person: TaskPerson) => void;
  /** People not offered (already chosen). */
  excludeIds?: readonly string[];
  disabled?: boolean;
  placeholder?: string;
  /** Keeps the label for assistive technology only, for a picker inside an already labeled group. */
  hideLabel?: boolean;
  className?: string;
}

export function PersonPicker({
  projectId,
  label,
  onSelect,
  excludeIds = [],
  disabled = false,
  placeholder = "Search people",
  hideLabel = false,
  className,
}: PersonPickerProps) {
  const people = useProjectPeople(projectId);
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = people;
  const [query, setQuery] = useState("");
  const [state, setState] = useState<PersonPickerState>(PERSON_PICKER_CLOSED);
  const listRef = useRef<HTMLUListElement>(null);
  const baseId = useId();
  const inputId = `${baseId}-input`;
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);

  const loaded = people.data?.pages.flatMap((page) => page.items) ?? [];
  const complete = people.isSuccess && !hasNextPage;
  const options = filterPeople(loaded, query, excludeIds);
  const open = state.open && !disabled;
  const activeIndex = state.activeIndex < options.length ? state.activeIndex : -1;

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  function pick(person: TaskPerson) {
    onSelect(person);
    setQuery("");
    setState(PERSON_PICKER_CLOSED);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const result = personPickerKey(
      { open, activeIndex },
      { key: event.key, altKey: event.altKey },
      options.length,
    );
    switch (result.kind) {
      case "ignore":
        return;
      case "move":
        setState(result.state);
        break;
      case "pick": {
        const person = options[result.index];
        if (person !== undefined) pick(person);
        break;
      }
      case "clear":
        setQuery("");
        break;
    }
    event.preventDefault();
  }

  const statusText = isError
    ? null
    : !complete
      ? "Loading people…"
      : options.length === 0
        ? query.trim() === ""
          ? "No one else can be chosen in this project."
          : "No one matches this search."
        : `${options.length} ${options.length === 1 ? "person" : "people"} found.`;

  return (
    <div data-slot="person-picker" className={cn("relative flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={inputId} className={cn("text-sm font-medium text-foreground", hideLabel && "sr-only")}>
        {label}
      </label>
      <div className="relative">
        <Input
          id={inputId}
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
          value={query}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            setQuery(next);
            setState(personPickerAfterInput(next, filterPeople(loaded, next, excludeIds).length));
          }}
          onKeyDown={onKeyDown}
          onClick={() => setState((current) => (current.open ? current : { open: true, activeIndex: -1 }))}
          onBlur={() => setState(PERSON_PICKER_CLOSED)}
          className="h-11 pe-9 md:h-9"
        />
        <ChevronsUpDown
          aria-hidden="true"
          className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
        />
      </div>
      {open ? (
        <div className="absolute inset-x-0 top-full z-50 mt-1 flex flex-col overflow-hidden rounded-md border border-border bg-popover shadow-md">
          <ul
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label={label}
            className={cn("max-h-60 overflow-y-auto", options.length > 0 && "py-1")}
          >
            {options.map((person, index) => (
              <li
                key={person.id}
                id={optionId(index)}
                data-index={index}
                role="option"
                aria-selected={index === activeIndex}
                // Keep focus in the input; the click picks.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(person)}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center px-3 text-base break-words text-foreground [overflow-wrap:anywhere] md:min-h-9 md:text-sm",
                  index === activeIndex ? "bg-soft-indigo text-brand-pressed" : "hover:bg-surface",
                )}
              >
                {personName(person.name)}
              </li>
            ))}
          </ul>
          {statusText !== null && (options.length === 0 || !complete) ? (
            <p className="px-3 py-2 text-sm text-text-secondary">{statusText}</p>
          ) : null}
        </div>
      ) : null}
      <span role="status" className="sr-only">
        {open ? statusText : null}
      </span>
      {isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-text">
          People could not be loaded.
          <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" onClick={() => void people.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}
