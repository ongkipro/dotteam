import { describe, expect, it } from "vitest";
import {
  filterPeople,
  PERSON_PICKER_CLOSED,
  personPickerAfterInput,
  personPickerKey,
} from "../../src/components/execution/logic/person-picker";

// `PersonPicker` keyboard model and search (`ui.execution-kit`, TASK-067):
// WAI-ARIA APG editable combobox with list autocomplete.

const PEOPLE = [
  { id: "user-ana", name: "Ana Example" },
  { id: "user-budi", name: "Budi Sample" },
  { id: "user-citra", name: "Citra  ANALYST" },
];

describe("filterPeople", () => {
  it("matches the folded search text anywhere in the name, in API order", () => {
    expect(filterPeople(PEOPLE, "").map((person) => person.id)).toEqual(["user-ana", "user-budi", "user-citra"]);
    expect(filterPeople(PEOPLE, "  ana ").map((person) => person.id)).toEqual(["user-ana", "user-citra"]);
    expect(filterPeople(PEOPLE, "citra analyst").map((person) => person.id)).toEqual(["user-citra"]);
    expect(filterPeople(PEOPLE, "zed")).toEqual([]);
  });

  it("leaves out excluded people", () => {
    expect(filterPeople(PEOPLE, "", ["user-budi"]).map((person) => person.id)).toEqual(["user-ana", "user-citra"]);
  });
});

describe("personPickerKey", () => {
  it("opens on ArrowDown at the first option and wraps from the last to the first", () => {
    expect(personPickerKey(PERSON_PICKER_CLOSED, { key: "ArrowDown" }, 3)).toEqual({
      kind: "move",
      state: { open: true, activeIndex: 0 },
    });
    expect(personPickerKey({ open: true, activeIndex: 0 }, { key: "ArrowDown" }, 3)).toEqual({
      kind: "move",
      state: { open: true, activeIndex: 1 },
    });
    expect(personPickerKey({ open: true, activeIndex: 2 }, { key: "ArrowDown" }, 3)).toEqual({
      kind: "move",
      state: { open: true, activeIndex: 0 },
    });
  });

  it("opens on ArrowUp at the last option and wraps from the first to the last", () => {
    expect(personPickerKey(PERSON_PICKER_CLOSED, { key: "ArrowUp" }, 3)).toEqual({
      kind: "move",
      state: { open: true, activeIndex: 2 },
    });
    expect(personPickerKey({ open: true, activeIndex: 0 }, { key: "ArrowUp" }, 3)).toEqual({
      kind: "move",
      state: { open: true, activeIndex: 2 },
    });
    expect(personPickerKey({ open: true, activeIndex: 2 }, { key: "ArrowUp" }, 3)).toEqual({
      kind: "move",
      state: { open: true, activeIndex: 1 },
    });
  });

  it("opens on Alt+ArrowDown without moving the active option", () => {
    expect(personPickerKey(PERSON_PICKER_CLOSED, { key: "ArrowDown", altKey: true }, 3)).toEqual({
      kind: "move",
      state: { open: true, activeIndex: -1 },
    });
  });

  it("opens with no active option when nothing matches", () => {
    expect(personPickerKey(PERSON_PICKER_CLOSED, { key: "ArrowDown" }, 0)).toEqual({
      kind: "move",
      state: { open: true, activeIndex: -1 },
    });
  });

  it("picks the active option on Enter and otherwise only holds the form back", () => {
    expect(personPickerKey({ open: true, activeIndex: 1 }, { key: "Enter" }, 3)).toEqual({ kind: "pick", index: 1 });
    expect(personPickerKey({ open: true, activeIndex: -1 }, { key: "Enter" }, 3)).toEqual({
      kind: "move",
      state: { open: true, activeIndex: -1 },
    });
    expect(personPickerKey(PERSON_PICKER_CLOSED, { key: "Enter" }, 3)).toEqual({
      kind: "move",
      state: PERSON_PICKER_CLOSED,
    });
  });

  it("closes an open list on Escape and clears the search text when already closed", () => {
    expect(personPickerKey({ open: true, activeIndex: 1 }, { key: "Escape" }, 3)).toEqual({
      kind: "move",
      state: PERSON_PICKER_CLOSED,
    });
    expect(personPickerKey(PERSON_PICKER_CLOSED, { key: "Escape" }, 3)).toEqual({ kind: "clear" });
  });

  it("leaves typing, Home, End and Tab to the input", () => {
    for (const key of ["a", "Home", "End", "Tab", "ArrowLeft"]) {
      expect(personPickerKey({ open: true, activeIndex: 0 }, { key }, 3)).toEqual({ kind: "ignore" });
    }
  });
});

describe("personPickerAfterInput", () => {
  it("opens with the first match active while there is search text", () => {
    expect(personPickerAfterInput("an", 2)).toEqual({ open: true, activeIndex: 0 });
    expect(personPickerAfterInput("zed", 0)).toEqual({ open: true, activeIndex: -1 });
    expect(personPickerAfterInput("  ", 3)).toEqual({ open: true, activeIndex: -1 });
  });
});
