import { exportCreateRequestSchema, EXPORT_REJECTION_REASONS, EXPORT_ROWS_MAX, EXPORT_SURFACES } from "@dotteam/shared/contracts/exports";
import { projectListFiltersQuerySchema } from "@dotteam/shared/contracts/projects";
import { intakeItemListQuerySchema } from "@dotteam/shared/contracts/requests";
import * as contract from "@dotteam/shared/contracts/saved-views";
import { workflowRunListQuerySchema } from "@dotteam/shared/contracts/workflow-runs";
import { describe, expect, it } from "vitest";
import { accepts, issuePaths } from "../helpers/process-contract-fixture";
import * as f from "../helpers/records-contract-fixture";

// TASK-196: saved views of the three lists and the export of the project list.

const LISTS = { projects: projectListFiltersQuerySchema, requests: intakeItemListQuerySchema, workflow_runs: workflowRunListQuerySchema };
/** Every place that takes the filters of a list. */
const PLACES = f.SURFACES.flatMap((surface) => [
  [surface, "a filter schema", contract.LIST_SURFACE_FILTER_SCHEMAS[surface], (filters: unknown) => filters],
  [surface, "a new view", contract.savedViewCreateRequestSchema, (filters: unknown) => ({ surface, name: "Mine", filters })],
  [surface, "a changed view", contract.savedViewUpdateRequestSchema, (filters: unknown) => ({ surface, filters, ...f.VERSION })],
  [surface, "a view that is read", contract.savedViewSchema, (filters: unknown) => f.view(surface, { filters })],
] as const);

it("keeps every enum, limit and reason", () => {
  expect(contract.LIST_SURFACES).toEqual(["projects", "requests", "workflow_runs"]);
  const limits = Object.fromEntries(Object.entries(contract).filter(([, value]) => typeof value === "number"));
  expect(limits).toEqual({ SAVED_VIEW_NAME_MAX_LENGTH: 80, SAVED_VIEW_FILTERS_JSON_MAX_LENGTH: 2000, SAVED_VIEWS_MAX: 20 });
  expect(EXPORT_SURFACES).toEqual(["projects"]);
  expect(EXPORT_ROWS_MAX).toBe(5000);
  expect(EXPORT_REJECTION_REASONS).toEqual({ tooLarge: "EXPORT_TOO_LARGE" });
});

describe("filters of a list", () => {
  it.each(f.SURFACES)("are every filter the list of %s has", (surface) => {
    const names = Object.keys(LISTS[surface].shape).sort();
    expect(Object.keys(contract.LIST_SURFACE_FILTER_SCHEMAS[surface].shape).sort()).toEqual(names);
    const sample = surface === "workflow_runs" ? { ...f.FILTERS.workflow_runs, projectId: "" } : f.FILTERS[surface];
    expect(Object.keys(sample).sort()).toEqual(names);
  });

  it.each(PLACES)("of %s are stored without a default or a change in %s", (surface, _place, schema, build) => {
    for (const filters of [{}, f.FILTERS[surface], { q: " Site  " }]) {
      const value = build(filters);
      expect(schema.parse(value)).toEqual(value);
    }
  });

  it.each(PLACES)("of %s take no cursor, limit, unknown filter or filter of another list in %s", (surface, _place, schema, build) => {
    const own = Object.keys(f.FILTERS[surface]);
    const foreign = f.SURFACES.flatMap((other) => Object.entries(f.FILTERS[other])).filter(([name]) => !own.includes(name) && name !== "projectId");
    expect(foreign.length).toBeGreaterThan(3);
    for (const [name, value] of [...foreign, ["cursor", "abc"], ["limit", 25], ["limit", "25"], ["sort", "name"]]) {
      expect(accepts(schema, build({ [name as string]: value })), String(name)).toBe(false);
    }
    for (const filters of [null, undefined, [], "q=site"]) {
      if (filters === undefined && _place === "a changed view") continue;
      expect(accepts(schema, build(filters)), JSON.stringify(filters)).toBe(false);
    }
  });

  it.each([
    ["projects", { lifecycle: "open" }],
    ["projects", { health: "good" }],
    ["projects", { archived: "only" }],
    ["projects", { teamId: "" }],
    ["projects", { needsOwner: "true" }],
    ["requests", { state: "closed" }],
    ["requests", { kind: "bug" }],
    ["requests", { mine: "true" }],
    ["requests", { mine: false }],
    ["workflow_runs", { state: "decided" }],
    ["workflow_runs", { person: "user-1" }],
    ["workflow_runs", { overdue: "true" }],
    ["workflow_runs", { overdue: false }],
    ["workflow_runs", { needsPerson: "true" }],
    ["workflow_runs", { needsPerson: false }],
    ["workflow_runs", { teamId: "team-1" }],
    ["workflow_runs", { projectId: "project-1" }],
    ["workflow_runs", { scopeType: "team", projectId: "project-1" }],
    ["workflow_runs", { scopeType: "organization", projectId: "project-1" }],
    ["workflow_runs", { scopeType: "project", teamId: "team-1" }],
    ["workflow_runs", { scopeType: "organization", teamId: "team-1" }],
  ] as const)("of %s refuse %j", (surface, filters) => {
    for (const [, place, schema, build] of PLACES.filter(([name]) => name === surface)) {
      expect(accepts(schema, build(filters)), place).toBe(false);
    }
  });

  it.each(f.SURFACES)("of %s fit their column", (surface) => {
    const schema = contract.LIST_SURFACE_FILTER_SCHEMAS[surface];
    // A control character is six characters of JSON, an emoji is one code point.
    const ids = { projects: { teamId: 128 }, requests: { projectId: 128, clientId: 128 }, workflow_runs: { teamId: 128, workflowId: 128 } }[surface];
    const filters = (id: string, q: string) => ({
      ...f.FILTERS[surface],
      ...Object.fromEntries(Object.entries(ids).map(([name, length]) => [name, `x${id.repeat(length - 1)}`])),
      q: q.repeat(120),
    });
    expect(accepts(schema, filters("i", "😀"))).toBe(true);
    const longest = filters("\u0001", "\u0001");
    if (surface === "projects") {
      // One id and one text always fit.
      expect(JSON.stringify(longest).length).toBeLessThanOrEqual(2000);
      expect(accepts(schema, longest)).toBe(true);
    } else {
      expect(issuePaths(schema, longest)).toEqual({ "": ["Use shorter filters."] });
    }
  });

  it("are stored as at most 2,000 characters", () => {
    const filters = (tail: number) => ({ projectId: `x${"\u0001".repeat(127)}`, clientId: `x${"\u0001".repeat(127)}`, q: `${"\u0001".repeat(71)}${"q".repeat(tail)}` });
    const tail = 2000 - JSON.stringify(filters(0)).length;
    expect(tail).toBeGreaterThan(0);
    expect(tail).toBeLessThan(49);
    expect(accepts(contract.savedViewRequestFiltersSchema, filters(tail))).toBe(true);
    expect(accepts(contract.savedViewRequestFiltersSchema, filters(tail + 1))).toBe(false);
  });
});

describe("saved views", () => {
  it("leave nothing but an id behind", () => {
    const removed = { ok: true, id: "view-1", status: "deleted" };
    expect(accepts(contract.savedViewRemovalResponseSchema, removed)).toBe(true);
    for (const status of ["active", "removed"]) expect(accepts(contract.savedViewRemovalResponseSchema, { ...removed, status })).toBe(false);
    for (const extra of [{ name: "Mine" }, { filters: {} }, { surface: "projects" }]) expect(accepts(contract.savedViewRemovalResponseSchema, { ...removed, ...extra })).toBe(false);
  });

  it("belong to one of the three lists", () => {
    for (const surface of ["clients", "", null, undefined]) {
      expect(issuePaths(contract.savedViewListQuerySchema, { surface })).toEqual({ surface: ["Choose projects, requests or workflow_runs."] });
      expect(issuePaths(contract.savedViewCreateRequestSchema, { surface, name: "Mine", filters: {} })).toEqual({ surface: ["Choose projects, requests or workflow_runs."] });
      expect(issuePaths(contract.savedViewUpdateRequestSchema, { surface, name: "Mine", ...f.VERSION })).toEqual({ surface: ["Choose projects, requests or workflow_runs."] });
    }
  });

  it("have no filters exactly when these no longer parse", () => {
    for (const surface of contract.LIST_SURFACES) expect(accepts(contract.savedViewSchema, { ...f.invalidView, surface })).toBe(true);
    for (const filters of [{}, null, f.FILTERS.requests]) expect(accepts(contract.savedViewSchema, { ...f.invalidView, filters })).toBe(false);
    expect(accepts(contract.savedViewSchema, f.view("projects", { filters: undefined }))).toBe(false);
    expect(accepts(contract.savedViewSchema, { ...f.invalidView, surface: "clients" })).toBe(false);
  });

  it("are at most 20 of one list, and only projects can be exported", () => {
    const list = (views: object[], canExport = false) => ({ ok: true, views, canExport });
    const many = (count: number) => Array.from({ length: count }, (_, index) => f.view("projects", { id: `view-${index}` }));
    expect(accepts(contract.savedViewListResponseSchema, list(many(20)))).toBe(true);
    expect(accepts(contract.savedViewListResponseSchema, list(many(21)))).toBe(false);
    expect(issuePaths(contract.savedViewListResponseSchema, list([f.view("projects"), f.invalidView]))).toEqual({ "": ["The views belong to one list."] });
    for (const surface of ["requests", "workflow_runs"] as const) {
      expect(issuePaths(contract.savedViewListResponseSchema, list([f.view(surface)], true))).toEqual({ "": ["Only the project list has an export."] });
    }
  });
});

describe("export", () => {
  const request = (change: object) => ({ surface: "projects", filters: f.FILTERS.projects, ...change });

  it("adds no default, and bounds the search text and the team like the project list", () => {
    expect(exportCreateRequestSchema.parse(request({ filters: {} }))).toEqual(request({ filters: {} }));
    const places = [...PLACES.filter(([surface]) => surface === "projects"), ["projects", "an export", exportCreateRequestSchema, (filters: unknown) => request({ filters })] as const];
    for (const [, place, schema, build] of places) {
      for (const [filters, valid] of [
        [{ q: "q".repeat(120) }, true],
        [{ q: "q".repeat(121) }, false],
        [{ teamId: "i".repeat(128) }, true],
        [{ teamId: "i".repeat(129) }, false],
        [{ teamId: "" }, false],
        [{ teamId: 7 }, false],
      ] as const) {
        expect(accepts(schema, build(filters)), `${place} ${JSON.stringify(filters)}`).toBe(valid);
        expect(accepts(projectListFiltersQuerySchema, filters)).toBe(valid);
      }
    }
  });

  it("takes the filters of the project list and nothing else", () => {
    expect(exportCreateRequestSchema.parse(request({}))).toEqual(request({}));
    for (const surface of ["requests", "workflow_runs", "clients", null, undefined]) {
      expect(issuePaths(exportCreateRequestSchema, request({ surface }))).toEqual({ surface: ["Only the project list can be exported."] });
    }
    for (const change of [
      { limit: 10 }, { filters: { limit: 10 } }, { filters: { cursor: "abc" } }, { filters: { mine: true } }, { filters: { needsOwner: "true" } },
      { filters: undefined }, { cursor: "abc" }, { columns: ["name"] }, { format: "csv" },
    ]) {
      expect(accepts(exportCreateRequestSchema, request(change)), JSON.stringify(change)).toBe(false);
    }
  });
});
