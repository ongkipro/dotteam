import {
  PROJECT_LIFECYCLES,
  PROJECT_REPORTING_MODES,
  projectDirectorySearchSchema,
  projectListQueryString,
} from "@dotteam/shared/contracts/projects";
import { describe, expect, it } from "vitest";
import {
  PROJECT_LIFECYCLES as DB_PROJECT_LIFECYCLES,
  PROJECT_REPORTING_MODES as DB_PROJECT_REPORTING_MODES,
} from "../../src/db/schema";

// TASK-039 shared project contract: enum parity with the D1 schema, the UI-02
// URL search schema and the list query string the client hooks send.
// TASK-096 adds the `archived` (`include`) filter.

describe("project contract", () => {
  it("keeps lifecycle and reporting-mode values equal to the D1 CHECK lists", () => {
    expect([...PROJECT_LIFECYCLES]).toEqual([...DB_PROJECT_LIFECYCLES]);
    expect([...PROJECT_REPORTING_MODES]).toEqual([...DB_PROJECT_REPORTING_MODES]);
  });

  it("parses a typed UI-02 search", () => {
    expect(
      projectDirectorySearchSchema.parse({
        q: "launch",
        lifecycle: "on_hold",
        teamId: "team-1",
        needsOwner: true,
        health: "at_risk",
        archived: "include",
      }),
    ).toEqual({
      q: "launch",
      lifecycle: "on_hold",
      teamId: "team-1",
      needsOwner: true,
      health: "at_risk",
      archived: "include",
    });
  });

  it("drops invalid UI-02 search values instead of failing the page", () => {
    expect(
      projectDirectorySearchSchema.parse({
        q: "q".repeat(121),
        lifecycle: "archived",
        teamId: "",
        needsOwner: "yes",
        health: "red",
        archived: "only",
        unrelated: "kept out",
      }),
    ).toEqual({});
  });

  it("builds the same list query for equal filters, omitting blanks", () => {
    expect(projectListQueryString({})).toBe("");
    expect(projectListQueryString({ q: "   " })).toBe("");
    expect(
      projectListQueryString(
        { q: " Launch & co ", lifecycle: "active", teamId: "team-1", needsOwner: false, health: "off_track" },
        { cursor: "abc.def", limit: 50 },
      ),
    ).toBe(
      "?q=Launch%20%26%20co&lifecycle=active&teamId=team-1&needsOwner=false&health=off_track&limit=50&cursor=abc.def",
    );
    expect(projectListQueryString({ health: "at_risk", archived: "include" }, { limit: 20 })).toBe(
      "?health=at_risk&archived=include&limit=20",
    );
  });
});
