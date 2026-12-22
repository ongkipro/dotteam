import { SEARCH_QUERY_LENGTH_MESSAGE } from "@dotteam/shared/contracts/search";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_PROJECTS,
  coordinationApi,
  resetCoordinationRows,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
} from "../helpers/coordination-fixture";
import { insertSearchTasks, searchAs, searchPath } from "../helpers/search-fixture";

// TASK-084 literal matching (`B03-L1-05`): `normalizeName(q)` of 2–120
// characters is matched with `instr()`, so `%` and `_` are ordinary
// characters and a 120-character query (well past D1's 50-byte LIKE pattern
// limit) matches without a pattern error; the query string is validated.

let fixture: CoordinationApiFixture;

const LONG_QUERY = "a%_".repeat(40);

beforeAll(async () => {
  fixture = await setupCoordinationApiFixture();
});

beforeEach(async () => {
  await resetCoordinationRows();
  await insertSearchTasks(COORD_PROJECTS.shared, fixture.owner.userId, [
    { id: "literal-percent", title: "Budget 100% done" },
    { id: "literal-underscore", title: "snake_case naming" },
    { id: "literal-wildcard-bait", title: "made check 100x done" },
    { id: "literal-long", title: `${LONG_QUERY} tail` },
  ]);
});

async function taskIds(q: string): Promise<string[]> {
  const page = await searchAs(fixture.deliveryStaff, { q, type: "task" });
  return page.items.map((item) => item.id).sort();
}

describe("search literal matching", () => {
  it("matches % and _ literally", async () => {
    expect(await taskIds("0%")).toEqual(["literal-percent"]);
    expect(await taskIds("e_c")).toEqual(["literal-underscore"]);
    expect(await taskIds("%_")).toEqual(["literal-long"]);
    expect(await taskIds("_%")).toEqual([]);
    // A LIKE pattern would match every title here.
    expect(await taskIds("%%")).toEqual([]);
  });

  it("matches a 120-character query without a pattern error", async () => {
    expect(LONG_QUERY).toHaveLength(120);
    expect(await taskIds(LONG_QUERY)).toEqual(["literal-long"]);
    const page = await searchAs(fixture.deliveryStaff, { q: LONG_QUERY });
    expect(page.counts).toEqual({ all: 1, project: 0, task: 1, milestone: 0, update: 0, handover: 0 });
  });

  it("normalizes case and whitespace before matching", async () => {
    expect(await taskIds("  BUDGET   100%  ")).toEqual(["literal-percent"]);
  });

  it("refuses a query outside 2–120 normalized characters and unknown filter values", async () => {
    for (const q of ["x", "  y  ", `${LONG_QUERY}b`]) {
      await expectApiError(await coordinationApi(fixture.deliveryStaff, searchPath({ q })), 422, "VALIDATION_FAILED", {
        fieldErrors: { q: [SEARCH_QUERY_LENGTH_MESSAGE] },
      });
    }
    await expectApiError(await coordinationApi(fixture.deliveryStaff, "/api/v1/search"), 422, "VALIDATION_FAILED", {
      fieldErrors: { q: [expect.any(String)] },
    });
    await expectApiError(
      await coordinationApi(fixture.deliveryStaff, searchPath({ q: "orbit", type: "comment" })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { type: [expect.any(String)] } },
    );
    await expectApiError(
      await coordinationApi(fixture.deliveryStaff, searchPath({ q: "orbit", includeClosed: "yes" })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { includeClosed: [expect.any(String)] } },
    );
    await expectApiError(
      await coordinationApi(fixture.deliveryStaff, searchPath({ q: "orbit", projectId: "p".repeat(129) })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { projectId: [expect.any(String)] } },
    );
    await expectApiError(
      await coordinationApi(fixture.deliveryStaff, searchPath({ q: "orbit", limit: "101" })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { limit: [expect.any(String)] } },
    );
  });
});
