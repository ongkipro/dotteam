import { taskListResponseSchema } from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_CURSOR_SORT_TUPLE_LENGTH,
  deriveCursorKey,
  signCursor,
  verifyCursor,
  type CursorPosition,
  type CursorScope,
} from "../../src/lib/api/cursor";
import { TASK_LIST_RESOURCE, TASK_LIST_SORT } from "../../src/lib/tasks/task-read";
import { expectApiError } from "../helpers/api-envelope";
import { PROJECT_USERS } from "../helpers/project-fixture";
import {
  TASK_PROJECTS,
  insertTasks,
  resetTaskRows,
  setupTaskApiFixture,
  taskApi,
  type SeededTask,
  type TaskApiFixture,
} from "../helpers/task-api-fixture";

// TASK-060 tuple sort (`B02-L1-06`, AC-INT-12): the task list sorts by
// priority, due date with undated tasks last, then `id`, and its signed
// cursor carries the `[priority, dueDate]` tuple. Paging over 60 tasks with
// tied priorities and due dates is gapless and duplicate-free; single-value
// cursors keep their format and binding.

let fixture: TaskApiFixture;

beforeAll(async () => {
  fixture = await setupTaskApiFixture();
});

beforeEach(async () => {
  await resetTaskRows();
});

const DUE_DATES = ["2027-01-05", "2027-01-05", null, "2027-02-01", "2027-01-05"] as const;

/**
 * 60 tasks: 20 at P1 and 40 at P2, due dates tied in threes and missing in
 * fifths, ids out of insertion order. At limit 25 both page boundaries fall
 * inside a run of equal priority and due date (P2 `2027-01-05` and P2
 * `2027-02-01`), so only the `id` tiebreaker separates the pages.
 */
function tiedTasks(): SeededTask[] {
  return Array.from({ length: 60 }, (_, index) => ({
    // A stride of 37 over 60 visits every number once, so ids are not in insertion order.
    id: `task-page-${String((index * 37) % 60).padStart(2, "0")}`,
    projectId: TASK_PROJECTS.x,
    priority: index % 3 === 0 ? 1 : 2,
    dueDate: DUE_DATES[index % DUE_DATES.length] ?? null,
    createdByUserId: PROJECT_USERS.directorX,
  }));
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The documented order, computed independently of SQL. */
function expectedOrder(tasks: readonly SeededTask[]): string[] {
  return [...tasks]
    .sort((left, right) => {
      const byPriority = (left.priority ?? 2) - (right.priority ?? 2);
      if (byPriority !== 0) {
        return byPriority;
      }
      const leftDue = left.dueDate ?? null;
      const rightDue = right.dueDate ?? null;
      if (leftDue !== rightDue) {
        if (leftDue === null) {
          return 1;
        }
        if (rightDue === null) {
          return -1;
        }
        return compareText(leftDue, rightDue);
      }
      return compareText(left.id, right.id);
    })
    .map((task) => task.id);
}

async function pageThrough(query: string, limit: number): Promise<{ pages: string[][]; cursors: (string | null)[] }> {
  const pages: string[][] = [];
  const cursors: (string | null)[] = [];
  let cursor: string | null = null;
  do {
    const separator = query === "" ? "?" : "&";
    const response = await taskApi(
      fixture.staffX,
      `/api/v1/projects/${TASK_PROJECTS.x}/tasks${query}${separator}limit=${limit}${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
    );
    expect(response.status).toBe(200);
    const body = taskListResponseSchema.parse(await response.json());
    pages.push(body.items.map((item) => item.id));
    cursor = body.nextCursor;
    cursors.push(cursor);
  } while (cursor !== null && pages.length < 10);
  return { pages, cursors };
}

describe("task list tuple paging", () => {
  it("pages 60 tasks with tied priorities at limit 25 gaplessly and without duplicates", async () => {
    const tasks = tiedTasks();
    await insertTasks(tasks);
    const { pages, cursors } = await pageThrough("", 25);
    expect(pages.map((page) => page.length)).toEqual([25, 25, 10]);
    expect(cursors.at(-1)).toBeNull();
    const seen = pages.flat();
    expect(new Set(seen).size).toBe(60);
    const expected = expectedOrder(tasks);
    expect(seen).toEqual(expected);
    // Both boundaries split a run of equal priority and due date.
    const byId = new Map(tasks.map((task) => [task.id, task]));
    for (const boundary of [25, 50]) {
      const [last, next] = [byId.get(expected[boundary - 1] ?? ""), byId.get(expected[boundary] ?? "")];
      expect(last?.priority).toBe(next?.priority);
      expect(last?.dueDate).not.toBeNull();
      expect(last?.dueDate).toBe(next?.dueDate);
    }
  });

  it("pages 60 tasks tied on priority and due date by id alone", async () => {
    const tasks = tiedTasks().map((task) => ({ ...task, priority: 1, dueDate: null }));
    await insertTasks(tasks);
    const { pages } = await pageThrough("", 25);
    expect(pages.map((page) => page.length)).toEqual([25, 25, 10]);
    expect(pages.flat()).toEqual(tasks.map((task) => task.id).toSorted());
  });

  it("keeps paging gapless when a page boundary falls inside a tie under a filter", async () => {
    const tasks = tiedTasks();
    await insertTasks(tasks);
    const { pages } = await pageThrough("?priority=1", 7);
    expect(pages.flat()).toEqual(expectedOrder(tasks.filter((task) => task.priority === 1)));
    expect(pages.map((page) => page.length)).toEqual([7, 7, 6]);
  });

  it("refuses a cursor under other filters or for another project", async () => {
    await insertTasks(tiedTasks());
    const first = taskListResponseSchema.parse(
      await (await taskApi(fixture.staffX, `/api/v1/projects/${TASK_PROJECTS.x}/tasks?limit=5`)).json(),
    );
    const cursor = encodeURIComponent(first.nextCursor ?? "");
    await expectApiError(
      await taskApi(fixture.staffX, `/api/v1/projects/${TASK_PROJECTS.x}/tasks?limit=5&priority=1&cursor=${cursor}`),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { cursor: ["Cursor is invalid or does not match this list."] } },
    );
    await expectApiError(
      await taskApi(fixture.staffX, `/api/v1/projects/${TASK_PROJECTS.closed}/tasks?limit=5&cursor=${cursor}`),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { cursor: ["Cursor is invalid or does not match this list."] } },
    );
    await expectApiError(
      await taskApi(fixture.directorX, `/api/v1/projects/${TASK_PROJECTS.x}/tasks?limit=5&cursor=${cursor}`),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { cursor: ["Cursor is invalid or does not match this list."] } },
    );
  });
});

describe("signed cursor sort tuples", () => {
  const scope: CursorScope = {
    actorId: "task-cursor-actor",
    resource: TASK_LIST_RESOURCE,
    filters: { projectId: TASK_PROJECTS.x },
    sort: TASK_LIST_SORT,
  };

  async function key(): Promise<CryptoKey> {
    return deriveCursorKey(env.BETTER_AUTH_SECRET);
  }

  it("round-trips a tuple sort value with a null member", async () => {
    const signingKey = await key();
    const position: CursorPosition = { sortValue: [1, null], id: "task-page-07" };
    expect(await verifyCursor(signingKey, scope, await signCursor(signingKey, scope, position))).toEqual(position);
  });

  it("keeps single-value cursors valid and distinct from tuples", async () => {
    const signingKey = await key();
    const scalar: CursorPosition = { sortValue: "2026-12-20T08:00:00Z", id: "item-07" };
    expect(await verifyCursor(signingKey, scope, await signCursor(signingKey, scope, scalar))).toEqual(scalar);
    const tuple: CursorPosition = { sortValue: ["2026-12-20T08:00:00Z"], id: "item-07" };
    expect(await verifyCursor(signingKey, scope, await signCursor(signingKey, scope, tuple))).toEqual(tuple);
  });

  it.each([
    ["an empty tuple", []],
    ["a tuple longer than the maximum", Array.from({ length: MAX_CURSOR_SORT_TUPLE_LENGTH + 1 }, () => 1)],
    ["a nested tuple", [[1], "2027-01-05"]],
    ["an object member", [{ priority: 1 }, null]],
    ["a boolean member", [true, null]],
  ])("refuses a correctly signed cursor carrying %s", async (_name, sortValue) => {
    const signingKey = await key();
    const forged = await signCursor(signingKey, scope, { sortValue: sortValue as never, id: "task-page-07" });
    expect(await verifyCursor(signingKey, scope, forged)).toBeNull();
  });

  it("refuses a tuple cursor bound to another sort", async () => {
    const signingKey = await key();
    const cursor = await signCursor(signingKey, scope, { sortValue: [1, "2027-01-05"], id: "task-page-07" });
    expect(await verifyCursor(signingKey, { ...scope, sort: "priority:asc,id:asc" }, cursor)).toBeNull();
  });
});
