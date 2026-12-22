import {
  UPDATE_COMPLETED_TASKS_MAX,
  UPDATE_COMPLETED_TASKS_TOO_MANY_MESSAGE,
  UPDATE_PERIOD_LENGTH_MESSAGE,
  UPDATE_PERIOD_ORDER_MESSAGE,
  type UpdateSuggestedTask,
} from "@dotteam/shared/contracts/updates";
import { describe, expect, it } from "vitest";
import {
  checkedTaskIds,
  completedTaskOptions,
  completedTasksProblem,
  COMPOSER_CONFLICT_MESSAGE,
  COMPOSER_GONE_MESSAGE,
  COMPOSER_UNAVAILABLE_MESSAGE,
  composerFailure,
  composerPeriodProblem,
  ComposerKeys,
  composerTextFrom,
  createUpdateInput,
  defaultUpdatePeriod,
  editUpdateInput,
  isCompletedTaskChecked,
  type ComposerRecord,
  type ComposerText,
} from "../../src/app/features/project-updates/update-composer-logic";

// TASK-077 (TASK-069 carry): the pure rules of the UI-04 update composer,
// covered so far by e2e only. Synthetic ids and titles.

function suggestion(id: string, title: string, assigneeName: string | null = null): UpdateSuggestedTask {
  return {
    task: { id, title },
    assignee: assigneeName === null ? null : { id: `user-${id}`, name: assigneeName },
    doneAt: "2027-01-11T09:42:00Z",
  };
}

function record(overrides: Partial<ComposerRecord> = {}): ComposerRecord {
  return {
    id: "update-1",
    status: "draft",
    version: 3,
    periodStart: "2027-01-05",
    periodEnd: "2027-01-11",
    summary: "Synthetic summary.",
    activeWork: "Synthetic active work.",
    nextSteps: "Synthetic next steps.",
    completedTasks: [
      { id: "task-b", title: "Stored task B", status: "done" },
      { id: "task-a", title: "Stored task A", status: "in_progress" },
    ],
    updatedAt: "2027-01-11T09:00:00Z",
    ...overrides,
  };
}

function textOf(saved: ComposerRecord): ComposerText {
  return composerTextFrom(saved, defaultUpdatePeriod("2027-01-11"));
}

const NO_CHOICES: ReadonlyMap<string, boolean> = new Map();

describe("update composer period (B02-L2-15)", () => {
  it("defaults to the seven WIB days ending today, across a month and a year boundary", () => {
    expect(defaultUpdatePeriod("2027-01-11")).toEqual({ periodStart: "2027-01-05", periodEnd: "2027-01-11" });
    expect(defaultUpdatePeriod("2027-03-02")).toEqual({ periodStart: "2027-02-24", periodEnd: "2027-03-02" });
    expect(defaultUpdatePeriod("2027-01-03")).toEqual({ periodStart: "2026-12-28", periodEnd: "2027-01-03" });
  });

  it("asks for both dates, refuses an inverted or over-long period and accepts 31 days", () => {
    expect(composerPeriodProblem("", "2027-01-11")).toBe("Choose a start and an end date.");
    expect(composerPeriodProblem("2027-01-05", "2027-02-30")).toBe("Choose a start and an end date.");
    expect(composerPeriodProblem("2027-01-12", "2027-01-11")).toBe(UPDATE_PERIOD_ORDER_MESSAGE);
    expect(composerPeriodProblem("2027-01-01", "2027-02-02")).toBe(UPDATE_PERIOD_LENGTH_MESSAGE);
    expect(composerPeriodProblem("2027-01-01", "2027-02-01")).toBeNull();
    expect(composerPeriodProblem("2027-01-11", "2027-01-11")).toBeNull();
  });
});

describe("completed-task options: task references only, never typed text", () => {
  it("lists the stored references first in their order, then the suggestions the record lacks, once each", () => {
    const options = completedTaskOptions(record(), [
      suggestion("task-c", "Suggested C", "Synthetic Staff"),
      suggestion("task-a", "Stored task A (suggested)", "Synthetic Director"),
      suggestion("task-c", "Suggested C again"),
    ]);
    expect(options).toEqual([
      { id: "task-b", title: "Stored task B", status: "done", assigneeName: null, stored: true },
      { id: "task-a", title: "Stored task A", status: "in_progress", assigneeName: "Synthetic Director", stored: true },
      { id: "task-c", title: "Suggested C", status: "done", assigneeName: "Synthetic Staff", stored: false },
    ]);
  });

  it("pre-checks at most UPDATE_COMPLETED_TASKS_MAX suggestions of a new composer", () => {
    const suggestions = Array.from({ length: UPDATE_COMPLETED_TASKS_MAX + 2 }, (_, index) =>
      suggestion(`task-${index}`, `Suggested ${index}`),
    );
    const options = completedTaskOptions(null, suggestions);
    const checked = checkedTaskIds(options, null, NO_CHOICES);
    expect(checked).toHaveLength(UPDATE_COMPLETED_TASKS_MAX);
    expect(checked).toEqual(suggestions.slice(0, UPDATE_COMPLETED_TASKS_MAX).map((entry) => entry.task.id));
    expect(completedTasksProblem(checked)).toBeNull();
  });

  it("keeps exactly the stored references checked for a saved record, and the member's own choice over both", () => {
    const saved = record();
    const options = completedTaskOptions(saved, [suggestion("task-c", "Suggested C")]);
    expect(checkedTaskIds(options, saved, NO_CHOICES)).toEqual(["task-b", "task-a"]);
    const choices = new Map([
      ["task-b", false],
      ["task-c", true],
    ]);
    expect(checkedTaskIds(options, saved, choices)).toEqual(["task-a", "task-c"]);
    expect(isCompletedTaskChecked(options[0]!, 0, saved, choices)).toBe(false);
    expect(isCompletedTaskChecked(options[2]!, 2, null, new Map([["task-c", false]]))).toBe(false);
  });

  it("names the too-many problem only above the limit", () => {
    const ids = (count: number) => Array.from({ length: count }, (_, index) => `task-${index}`);
    expect(completedTasksProblem(ids(UPDATE_COMPLETED_TASKS_MAX))).toBeNull();
    expect(completedTasksProblem(ids(UPDATE_COMPLETED_TASKS_MAX + 1))).toBe(UPDATE_COMPLETED_TASKS_TOO_MANY_MESSAGE);
  });
});

describe("create and edit bodies", () => {
  it("starts a new composer on the default period with empty text and sends every field on create", () => {
    const text = composerTextFrom(null, defaultUpdatePeriod("2027-01-11"));
    expect(text).toEqual({ periodStart: "2027-01-05", periodEnd: "2027-01-11", summary: "", activeWork: "", nextSteps: "" });
    const checked = ["task-c"];
    const input = createUpdateInput({ ...text, summary: "Shipped." }, checked);
    expect(input).toEqual({
      periodStart: "2027-01-05",
      periodEnd: "2027-01-11",
      summary: "Shipped.",
      activeWork: "",
      nextSteps: "",
      completedTaskIds: ["task-c"],
    });
    checked.push("task-d");
    expect(input.completedTaskIds).toEqual(["task-c"]);
  });

  it("loads a saved record's own period and text, not the default", () => {
    expect(textOf(record())).toEqual({
      periodStart: "2027-01-05",
      periodEnd: "2027-01-11",
      summary: "Synthetic summary.",
      activeWork: "Synthetic active work.",
      nextSteps: "Synthetic next steps.",
    });
  });

  it("sends nothing when nothing changed", () => {
    const saved = record();
    expect(editUpdateInput(saved, textOf(saved), ["task-a", "task-b"])).toBeNull();
  });

  it("sends only the changed fields with the version, and completed tasks as add and remove lists", () => {
    const saved = record();
    const text = { ...textOf(saved), summary: "Changed summary.", periodEnd: "2027-01-12" };
    expect(editUpdateInput(saved, text, ["task-a", "task-c"])).toEqual({
      expectedVersion: 3,
      periodEnd: "2027-01-12",
      summary: "Changed summary.",
      addCompletedTaskIds: ["task-c"],
      removeCompletedTaskIds: ["task-b"],
    });
    expect(editUpdateInput(saved, textOf(saved), ["task-b"])).toEqual({
      expectedVersion: 3,
      removeCompletedTaskIds: ["task-a"],
    });
  });
});

describe("ComposerKeys: one Idempotency-Key per command and body", () => {
  function counter(): () => string {
    let next = 0;
    return () => `key-${++next}`;
  }

  it("reuses a key for a retry of the same body, and issues a new one for another body or command", () => {
    const keys = new ComposerKeys(counter());
    expect(keys.keyFor("create", { summary: "A" })).toBe("key-1");
    expect(keys.keyFor("create", { summary: "A" })).toBe("key-1");
    expect(keys.keyFor("create", { summary: "B" })).toBe("key-2");
    expect(keys.keyFor("post", { summary: "B" })).toBe("key-3");
    expect(keys.keyFor("create", { summary: "B" })).toBe("key-2");
  });

  it("drops a key once its command succeeded, leaving the other commands' keys", () => {
    const keys = new ComposerKeys(counter());
    keys.keyFor("edit", { expectedVersion: 1 });
    keys.keyFor("post", { expectedVersion: 1 });
    keys.succeeded("edit");
    expect(keys.keyFor("edit", { expectedVersion: 1 })).toBe("key-3");
    expect(keys.keyFor("post", { expectedVersion: 1 })).toBe("key-2");
  });
});

describe("composerFailure", () => {
  const failure = (code: Parameters<typeof composerFailure>[0]["code"], fieldErrors = {}) =>
    composerFailure({ code, message: "Synthetic server message.", fieldErrors });

  it("maps a stale version or a refused transition to the reload conflict", () => {
    expect(failure("VERSION_CONFLICT")).toEqual({ kind: "conflict", message: COMPOSER_CONFLICT_MESSAGE });
    expect(failure("TRANSITION_REJECTED")).toEqual({ kind: "conflict", message: COMPOSER_CONFLICT_MESSAGE });
  });

  it("maps a hidden or deleted update to gone, and field errors to the fields", () => {
    expect(failure("NOT_FOUND")).toEqual({ kind: "gone", message: COMPOSER_GONE_MESSAGE });
    const fieldErrors = { summary: ["Write a summary."] };
    expect(failure("VALIDATION_FAILED", fieldErrors)).toEqual({
      kind: "fields",
      message: "Check the highlighted fields.",
      fieldErrors,
    });
  });

  it("explains a lost session or permission, and never shows the server's own text for anything else", () => {
    expect(failure("AUTH_REQUIRED").kind).toBe("form");
    expect(failure("AUTH_REQUIRED").message).toMatch(/^Your session has ended\./);
    expect(failure("FORBIDDEN")).toEqual({ kind: "form", message: "You can no longer write updates on this project." });
    for (const code of ["TEMPORARILY_UNAVAILABLE", "IDEMPOTENCY_CONFLICT", "RATE_LIMITED"] as const) {
      expect(failure(code), code).toEqual({ kind: "form", message: COMPOSER_UNAVAILABLE_MESSAGE });
    }
  });
});
