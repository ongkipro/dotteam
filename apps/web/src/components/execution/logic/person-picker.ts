import { normalizeName } from "@dotteam/shared/contracts/common";
import type { TaskPerson } from "@dotteam/shared/contracts/tasks";

// Filtering and keyboard model of `PersonPicker` (`ui.execution-kit`): an
// editable combobox with a list popup (WAI-ARIA APG "combobox with list
// autocomplete"). Down/Up open the list and move the active option with
// wrap-around, Alt+Down opens it without moving, typing opens it with the
// first match active (automatic selection), Enter picks the active
// option (with nothing active it only keeps a surrounding form from
// submitting), Escape closes the open list or else clears the search text.
// Tab leaves the input, and blur closes the list without picking.

/** People whose name contains the search text (NFKC, case and spacing folded), in API order. */
export function filterPeople(
  people: readonly TaskPerson[],
  query: string,
  excludeIds: readonly string[] = [],
): TaskPerson[] {
  const needle = normalizeName(query);
  const excluded = new Set(excludeIds);
  return people.filter(
    (person) => !excluded.has(person.id) && (needle === "" || normalizeName(person.name).includes(needle)),
  );
}

export interface PersonPickerState {
  open: boolean;
  /** Index of the active option in the filtered list; `-1` when none. */
  activeIndex: number;
}

export const PERSON_PICKER_CLOSED: PersonPickerState = { open: false, activeIndex: -1 };

/** State after the search text changed: open, first match active when there is search text. */
export function personPickerAfterInput(query: string, optionCount: number): PersonPickerState {
  return { open: true, activeIndex: query.trim() !== "" && optionCount > 0 ? 0 : -1 };
}

export interface PersonPickerKey {
  key: string;
  altKey?: boolean;
}

export type PersonPickerKeyResult =
  | { kind: "ignore" }
  | { kind: "move"; state: PersonPickerState }
  | { kind: "pick"; index: number }
  | { kind: "clear" };

/**
 * What a key press in the combobox input does. `optionCount` is the length of
 * the filtered list. Anything but `ignore` means the default browser action
 * (caret move, form submit) is prevented.
 */
export function personPickerKey(
  state: PersonPickerState,
  input: PersonPickerKey,
  optionCount: number,
): PersonPickerKeyResult {
  switch (input.key) {
    case "ArrowDown": {
      if (input.altKey) return { kind: "move", state: { open: true, activeIndex: state.activeIndex } };
      if (optionCount === 0) return { kind: "move", state: { open: true, activeIndex: -1 } };
      if (!state.open) return { kind: "move", state: { open: true, activeIndex: Math.max(state.activeIndex, 0) } };
      return { kind: "move", state: { open: true, activeIndex: (state.activeIndex + 1) % optionCount } };
    }
    case "ArrowUp": {
      if (optionCount === 0) return { kind: "move", state: { open: true, activeIndex: -1 } };
      if (!state.open || state.activeIndex <= 0) {
        return { kind: "move", state: { open: true, activeIndex: optionCount - 1 } };
      }
      return { kind: "move", state: { open: true, activeIndex: state.activeIndex - 1 } };
    }
    case "Enter":
      if (state.open && state.activeIndex >= 0 && state.activeIndex < optionCount) {
        return { kind: "pick", index: state.activeIndex };
      }
      return { kind: "move", state };
    case "Escape":
      return state.open ? { kind: "move", state: PERSON_PICKER_CLOSED } : { kind: "clear" };
    default:
      return { kind: "ignore" };
  }
}
