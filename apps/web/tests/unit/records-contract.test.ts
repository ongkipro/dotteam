import { patRouteAccess } from "@dotteam/shared/contracts/integrations";
import * as clients from "@dotteam/shared/contracts/clients";
import * as exportsContract from "@dotteam/shared/contracts/exports";
import * as requests from "@dotteam/shared/contracts/requests";
import * as views from "@dotteam/shared/contracts/saved-views";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { accepts, AT, fieldsOf, issuePaths, withUnknownField } from "../helpers/process-contract-fixture";
import * as f from "../helpers/records-contract-fixture";

// TASK-196: the contracts of clients, requests, saved views and the export
// (`shared.client-contracts`, `shared.request-contracts`,
// `shared.list-surfaces`). This file covers what all of them share; the rules
// of each have their own file.

const CONTRACTS = { ...clients, ...requests, ...views, ...exportsContract };
const { VERSION, committed, page } = f;
const newTask = { title: "Translate", assigneeUserId: "user-2" };

/** Valid values of every request, response and record; the first word is the file. */
const FIXTURES: Record<string, [schema: z.ZodType, ...values: object[]]> = {
  "client: ref": [clients.clientRecordRefSchema, f.clientRef],
  "client: name": [clients.clientRecordNameSchema, { name: "Toko Example" }],
  "client: list query": [clients.clientRecordListQuerySchema, {}, { status: "all", q: "toko" }],
  "client: list item": [clients.clientRecordListItemSchema, f.clientItem, { ...f.clientItem, contractEndOn: null }],
  "client: list": [clients.clientRecordListResponseSchema, page(f.clientItem)],
  "client: contact": [clients.clientContactSchema, f.contact],
  "client: actions": [clients.clientRecordAllowedActionsSchema, f.NO_CLIENT_ACTIONS],
  "client: detail": [
    clients.clientRecordDetailSchema,
    f.client,
    { ...f.client, contractStartOn: null, contractEndOn: null, contacts: [], projects: [] },
    { ...f.client, status: "archived", allowedActions: { ...f.NO_CLIENT_ACTIONS, unarchive: true, removeContact: true } },
  ],
  "client: read": [clients.clientRecordDetailResponseSchema, { ok: true, client: f.client }],
  "client: create": [
    clients.clientRecordCreateRequestSchema,
    { name: "Toko Example" },
    {
      name: "Toko Example", contractReference: "C-1", contractStartOn: "2026-02-01", contractEndOn: "2027-01-31",
      servicePackage: "Care plan", scopeSummary: "Site", notes: "Calls on Monday",
    },
    { name: "Toko Example", contractReference: "", contractStartOn: null, contractEndOn: null, servicePackage: "", scopeSummary: "", notes: "" },
  ],
  "client: update": [
    clients.clientRecordUpdateRequestSchema,
    ...[
      { name: "Toko" }, { contractReference: "" }, { contractStartOn: null }, { contractStartOn: "2026-02-01" }, { contractEndOn: null },
      { contractEndOn: "2027-01-31" }, { servicePackage: "" }, { scopeSummary: "" }, { notes: "" },
    ].map((change) => ({ ...change, ...VERSION })),
  ],
  "client: versioned": [clients.clientRecordVersionedRequestSchema, VERSION],
  "client: command": [
    clients.clientRecordCommandResponseSchema,
    { ok: true, client: f.client, ...committed },
    { ok: true, client: f.client, version: 1, mutationId: null },
  ],
  "client: add contact": [
    clients.clientContactCreateRequestSchema,
    { name: "Citra Example" },
    { name: "Citra Example", roleTitle: "Manager", email: "citra@example.test", phone: "+62 000 0000" },
    { name: "Citra Example", roleTitle: "", email: "", phone: "" },
  ],
  "client: change contact": [
    clients.clientContactUpdateRequestSchema,
    ...[{ name: "Citra" }, { roleTitle: "" }, { email: "" }, { phone: "" }].map((change) => ({ ...change, ...VERSION })),
  ],
  "client: remove contact": [clients.clientContactRemoveRequestSchema, VERSION],
  "client: contact command": [
    clients.clientContactCommandResponseSchema,
    { ok: true, contact: f.contact, ...committed },
    { ok: true, contact: f.contact, version: 1, mutationId: null },
  ],
  "client: contact removed": [clients.clientContactRemovalResponseSchema, { ok: true, id: "contact-1", status: "removed" }],
  "client: of a project": [
    clients.clientRecordProjectResponseSchema,
    f.leaderClientOfProject,
    { ...f.leaderClientOfProject, client: null, allowedActions: { link: true, unlink: false } },
    f.staffClientOfProject,
    { ...f.staffClientOfProject, client: null },
  ],
  "client: link": [clients.clientRecordLinkRequestSchema, { clientId: "client-1", ...VERSION }, { clientId: null, ...VERSION }],
  "client: linked": [
    clients.clientRecordLinkResponseSchema,
    { ...f.leaderClientOfProject, ...committed },
    { ...f.leaderClientOfProject, client: null, allowedActions: { link: true, unlink: false }, version: 1, mutationId: null },
    { ...f.staffClientOfProject, ...committed },
    { ...f.staffClientOfProject, client: null, version: 1, mutationId: null },
  ],
  "request: list query": [
    requests.intakeItemListQuerySchema,
    {},
    { state: "decided", kind: "idea", projectId: "project-1", clientId: "client-1", mine: "true", q: "language" },
  ],
  "request: list item": [
    requests.intakeItemListItemSchema,
    f.requestItem,
    { ...f.requestItem, project: null },
    { ...f.requestItem, status: "out_of_scope", scopeChangeStatus: "approved" },
    f.hiddenRequestItem,
  ],
  "request: list": [requests.intakeItemListResponseSchema, page(f.requestItem), page({ ...f.requestItem, project: null }), page(f.hiddenRequestItem)],
  "request: scope change": [
    requests.scopeChangeWithCostSchema,
    f.scopeChange("proposed"),
    f.scopeChange("approved"),
    f.scopeChange("rejected"),
    f.scopeChange("proposed", { ...f.withoutPlan, scheduleImpactDays: 0, costImpactIdr: 0 }),
    f.scopeChange("rejected", { scheduleImpactDays: -3650, costImpactIdr: -1_500_000, addMilestones: [{ ...f.milestone, startDate: "2027-02-01" }] }),
  ],
  "request: scope change for staff": [
    requests.scopeChangeWithoutCostSchema,
    f.scopeChange("proposed", f.withoutCost),
    f.scopeChange("approved", f.withoutCost),
    f.scopeChange("rejected", f.withoutCost),
    f.scopeChange("proposed", { ...f.withoutCost, ...f.withoutPlan, scheduleImpactDays: -1 }),
  ],
  "request: plan impact": [
    requests.scopeChangePlanImpactSchema,
    f.planImpact,
    { ...f.planImpact, after: { progress: { kind: "unknown", reason: "zero_denominator" }, lastTargetDate: null } },
    { ...f.planImpact, before: { ...f.planImpact.before, lastTargetDate: null } },
  ],
  "request: actions": [requests.intakeItemAllowedActionsSchema, f.requestActions()],
  "request: detail": [
    requests.intakeItemDetailSchema,
    ...f.REQUEST_STATUSES.flatMap((status) => [f.leaderRequest(status), f.staffRequest(status), f.hiddenRequest(status)]),
    f.leaderRequest("triage", { project: null, client: null, sourceRef: null }),
    f.hiddenRequest("triage", { sourceRef: null }),
    f.leaderRequest("out_of_scope", { planImpact: f.planImpact }),
  ],
  "request: read": [requests.intakeItemDetailResponseSchema, { ok: true, request: f.hiddenRequest("rejected") }],
  "request: create": [
    requests.intakeItemCreateRequestSchema,
    { kind: "request", title: "Add a second language" },
    { kind: "idea", title: "Shop", description: "", projectId: "project-1" },
    { kind: "idea", title: "Shop", description: "Later", sourceRef: "Call", projectId: "project-1", clientId: "client-1" },
  ],
  "request: update": [
    requests.intakeItemUpdateRequestSchema,
    ...[
      { kind: "idea" }, { title: "Shop" }, { description: "" }, { sourceRef: null }, { sourceRef: "Call" }, { projectId: null },
      { projectId: "project-1" }, { clientId: null }, { clientId: "client-1" },
    ].map((change) => ({ ...change, ...VERSION })),
  ],
  "request: transition": [
    requests.intakeItemTransitionRequestSchema,
    { action: "start_triage", ...VERSION },
    { action: "reject", reason: "Not this year", ...VERSION },
  ],
  "request: accept": [
    requests.intakeItemAcceptRequestSchema,
    { mode: "create", task: newTask, ...VERSION },
    { mode: "link", taskId: "task-1", ...VERSION },
  ],
  "request: propose": [
    requests.scopeChangeCreateRequestSchema,
    f.scopeChangeRequest,
    { ...f.scopeChangeRequest, scheduleImpactDays: 0, costImpactIdr: 0, addMilestones: [], excludeMilestoneIds: [] },
    { ...f.scopeChangeRequest, scheduleImpactDays: -14, costImpactIdr: -1_500_000 },
  ],
  "request: decision": [
    requests.scopeChangeDecisionRequestSchema,
    { decision: "approve", ...VERSION },
    { decision: "reject", reason: "Too late", ...VERSION },
  ],
  "request: command": [
    requests.intakeItemCommandResponseSchema,
    { ok: true, request: f.leaderRequest("triage"), ...committed },
    { ok: true, request: f.staffRequest("captured"), version: 1, mutationId: null },
    { ok: true, request: f.hiddenRequest("in_scope"), mutationId: "mutation-1" },
    { ok: true, request: f.hiddenRequest("captured"), mutationId: null },
  ],
  "view: project filters": [views.savedViewProjectFiltersSchema, {}, f.FILTERS.projects],
  "view: request filters": [views.savedViewRequestFiltersSchema, {}, f.FILTERS.requests],
  "view: run filters": [views.savedViewRunFiltersSchema, {}, f.FILTERS.workflow_runs, { scopeType: "project", projectId: "project-1" }],
  "view: list query": [views.savedViewListQuerySchema, { surface: "workflow_runs" }],
  "view: view": [views.savedViewSchema, ...f.SURFACES.map((surface) => f.view(surface)), f.view("projects", { filters: {} }), f.invalidView],
  "view: list": [
    views.savedViewListResponseSchema,
    { ok: true, views: [f.view("projects")], canExport: true },
    { ok: true, views: [f.view("requests"), f.invalidView], canExport: false },
    { ok: true, views: [], canExport: true },
  ],
  "view: create": [
    views.savedViewCreateRequestSchema,
    ...f.SURFACES.map((surface) => ({ surface, name: "My list", filters: f.FILTERS[surface] })),
    { surface: "projects", name: "Everything", filters: {} },
  ],
  "view: update": [
    views.savedViewUpdateRequestSchema,
    ...f.SURFACES.flatMap((surface) => [
      { surface, name: "My list", ...VERSION },
      { surface, filters: f.FILTERS[surface], ...VERSION },
    ]),
  ],
  "view: delete": [views.savedViewDeleteRequestSchema, VERSION],
  "view: command": [
    views.savedViewCommandResponseSchema,
    { ok: true, view: f.view("requests"), ...committed },
    { ok: true, view: f.view("requests"), version: 1, mutationId: null },
  ],
  "view: deleted": [views.savedViewRemovalResponseSchema, { ok: true, id: "view-1", status: "deleted" }],
  "export: create": [exportsContract.exportCreateRequestSchema, { surface: "projects", filters: {} }, { surface: "projects", filters: f.FILTERS.projects }],
};

/** Texts that nobody has to type, search words, and names of people as the directory has them. */
const MAY_BE_EMPTY =
  /(^|\.)(q|roleTitle|email|phone|contractReference|servicePackage|scopeSummary|notes|description|criteria)$|(^|\.)(capturedBy|decidedBy|proposedBy)\.name$/;
/** Fields without a `null` in every fixture that nests them; the record's own fixtures have it. */
const MAY_BE_NULL = /(^|\.)(contractStartOn|contractEndOn|sourceRef|startDate|lastTargetDate)$|^request\.(client|project)$/;
/** Optional fields: every filter, what a create may leave out, and the client of a request while `clients` is off. */
const FILTER = /(^|\.)filters\.\w+$/;
const MAY_BE_ABSENT: Record<string, RegExp> = {
  "client: list query": /^(status|q)$/,
  "client: create": /^(contractReference|contractStartOn|contractEndOn|servicePackage|scopeSummary|notes)$/,
  "client: add contact": /^(roleTitle|email|phone)$/,
  "request: list query": /^\w+$/,
  "request: detail": /^client$/,
  "request: create": /^(description|sourceRef|projectId|clientId)$/,
  "request: propose": /^addMilestones\.\*\.(criteria|startDate)$/,
  "request: command": /^request\.client$/,
  "view: project filters": /^\w+$/,
  "view: request filters": /^\w+$/,
  "view: run filters": /^(?!scopeType$)\w+$/,
  "view: view": FILTER,
  "view: list": FILTER,
  "view: create": FILTER,
  "view: update": FILTER,
  "view: command": FILTER,
  "export: create": FILTER,
};
const MAY_BE_ZERO = /(^|\.)(contactCount|projectCount|scheduleImpactDays|costImpactIdr|percent|weightedVerified)$/;
const MAY_BE_NEGATIVE = /(^|\.)(scheduleImpactDays|costImpactIdr)$/;
const MAY_BE_FRACTION = /(^|\.)(percent|weightedVerified)$/;

describe("schema fixtures", () => {
  it("covers every schema of the four contracts", () => {
    const covered = new Set(Object.values(FIXTURES).map(([schema]) => schema));
    const missing = Object.entries(CONTRACTS)
      .filter(([name, value]) => name.endsWith("Schema") && !covered.has(value as z.ZodType))
      .map(([name]) => name);
    expect(missing).toEqual([]);
  });

  it.each(Object.entries(FIXTURES))("%s accepts its fixtures and refuses an unknown field at every level", (_, [schema, ...values]) => {
    for (const value of values) {
      expect(schema.safeParse(value).error).toBeUndefined();
      for (const changed of withUnknownField(value)) {
        expect(accepts(schema, changed), JSON.stringify(changed).slice(0, 300)).toBe(false);
      }
    }
  });

  it.each(Object.entries(FIXTURES))("%s needs every field that is not optional", (name, [schema, ...values]) => {
    // A field that every fixture has and one fixture can lose is optional by accident.
    const always = Object.keys(values[0] ?? {}).filter((key) => values.every((value) => key in value));
    const optional = always.filter((key) => values.some((value) => accepts(schema, f.without(value, key))));
    expect(optional, name).toEqual([]);
  });

  it.each(Object.entries(FIXTURES))("%s refuses a missing, empty or malformed value in every field", (name, [schema, ...values]) => {
    const fields = values.map((value) => fieldsOf(value));
    const seen = (path: string, value: unknown) => fields.some((list) => list.some((field) => field.path === path && field.value === value));
    const accepted = new Set<string>();
    values.forEach((_value, index) => {
      for (const { path, value, change } of fields[index]!) {
        const wrong: unknown[] = seen(path, null) || MAY_BE_NULL.test(path) ? [] : [null];
        if (!MAY_BE_ABSENT[name]?.test(path)) wrong.push(undefined);
        if (typeof value === "string" && !seen(path, "") && !MAY_BE_EMPTY.test(path)) wrong.push("");
        if (value === AT) wrong.push("2026-12-27 03:00:00");
        if (typeof value === "boolean") wrong.push(String(value), Number(value));
        if (/^ok$/.test(path)) wrong.push(false);
        if (typeof value === "number") {
          wrong.push(String(value));
          if (!MAY_BE_FRACTION.test(path)) wrong.push(1.5);
          if (!MAY_BE_NEGATIVE.test(path)) wrong.push(-1);
          if (!MAY_BE_ZERO.test(path)) wrong.push(0);
        }
        for (const bad of wrong) {
          if (accepts(schema, change(bad))) accepted.add(`${path}: ${JSON.stringify(bad)}`);
        }
      }
    });
    expect([...accepted]).toEqual([]);
  });

  it.each(Object.entries(FIXTURES))("%s can be published as JSON Schema by the OpenAPI generator", (_, [schema]) => {
    expect(z.toJSONSchema(schema, { io: "input" })).toBeTypeOf("object");
  });

  it("starts every export with a noun of its file", () => {
    const nouns = [
      [clients, /^(client(Record|Contact)|CLIENT_(RECORD|CONTACT))/],
      [requests, /^(intakeItem|scopeChange|INTAKE_ITEM|SCOPE_CHANGE)/],
      [views, /^(savedView|SAVED_VIEW|LIST_SURFACE)/],
      [exportsContract, /^(export|EXPORT)/],
    ] as const;
    for (const [contract, noun] of nouns) {
      expect(Object.keys(contract).filter((name) => !noun.test(name))).toEqual([]);
    }
  });

  it("gives every query as one flat object, whose fields the generator lists", () => {
    const queries = Object.entries(CONTRACTS).filter(([name]) => name.endsWith("QuerySchema"));
    expect(queries.map(([name]) => name)).toEqual(["clientRecordListQuerySchema", "intakeItemListQuerySchema", "savedViewListQuerySchema"]);
    for (const [name, schema] of queries) {
      expect(z.toJSONSchema(schema as z.ZodType, { io: "input" }).properties, name).toBeTypeOf("object");
    }
  });
});

describe("limits of request texts", () => {
  const at = (name: string, key: string, index = -1): [z.ZodType, (text: unknown) => object] => {
    const [schema, ...values] = FIXTURES[name]!;
    return [schema, (text) => ({ ...values.at(index), [key]: text })];
  };
  const TEXTS: Record<string, [max: number, schema: z.ZodType, build: (text: string) => object]> = {
    "client create name": [120, ...at("client: create", "name")],
    "client create reference": [120, ...at("client: create", "contractReference")],
    "client create package": [500, ...at("client: create", "servicePackage")],
    "client create summary": [4000, ...at("client: create", "scopeSummary")],
    "client create notes": [4000, ...at("client: create", "notes")],
    "client name": [120, ...at("client: update", "name")],
    "client reference": [120, ...at("client: update", "contractReference")],
    "client package": [500, ...at("client: update", "servicePackage")],
    "client summary": [4000, ...at("client: update", "scopeSummary")],
    "client notes": [4000, ...at("client: update", "notes")],
    "contact create name": [120, ...at("client: add contact", "name")],
    "contact create role": [120, ...at("client: add contact", "roleTitle")],
    "contact create phone": [40, ...at("client: add contact", "phone")],
    "contact name": [120, ...at("client: change contact", "name")],
    "contact role": [120, ...at("client: change contact", "roleTitle")],
    "contact phone": [40, ...at("client: change contact", "phone")],
    "request create title": [120, ...at("request: create", "title")],
    "request create description": [4000, ...at("request: create", "description")],
    "request create source": [500, ...at("request: create", "sourceRef")],
    "request title": [120, ...at("request: update", "title")],
    "request description": [4000, ...at("request: update", "description")],
    "request source": [500, ...at("request: update", "sourceRef")],
    "request reason": [500, ...at("request: transition", "reason")],
    "scope change reason": [500, ...at("request: propose", "reason")],
    "decision reason": [500, ...at("request: decision", "reason")],
    ...Object.fromEntries(
      f.SURFACES.flatMap((surface) => [
        [`view create name of ${surface}`, [80, views.savedViewCreateRequestSchema, (name: string) => ({ surface, name, filters: {} })]],
        [`view name of ${surface}`, [80, views.savedViewUpdateRequestSchema, (name: string) => ({ surface, name, ...VERSION })]],
      ]),
    ),
  };
  const SEVERAL_LINES = /summary|notes|description|reason/;
  const BLANK = /reference$|package|summary|notes|role|phone|description/;

  it.each(Object.entries(TEXTS))("bounds the %s in code points", (_, [max, schema, build]) => {
    // Two UTF-16 units, one code point.
    expect(schema.safeParse(build("😀".repeat(max))).error).toBeUndefined();
    expect(accepts(schema, build("😀".repeat(max + 1)))).toBe(false);
    expect(accepts(schema, build("a".repeat(max + 1)))).toBe(false);
  });

  it.each(Object.entries(TEXTS))("refuses text in the %s that cannot be stored or shown", (name, [, schema, build]) => {
    for (const text of ["a\u0000b", "a\u0007b", "a\u001bb", "a\u007fb", "a\ud800b", "a\udc00b"]) {
      expect(accepts(schema, build(text)), JSON.stringify(text)).toBe(false);
    }
    for (const text of ["a\tb", "a\nb", "a\r\nb"]) expect(accepts(schema, build(text)), JSON.stringify(text)).toBe(SEVERAL_LINES.test(name));
    if (!SEVERAL_LINES.test(name)) expect(accepts(schema, build("a\u2028b"))).toBe(false);
  });

  it.each(Object.entries(TEXTS))("knows whether the %s may be blank", (name, [, schema, build]) => {
    for (const text of ["", "   "]) expect(accepts(schema, build(text)), JSON.stringify(text)).toBe(BLANK.test(name));
  });

  it.each(Object.entries(TEXTS).filter(([name]) => / name| title/.test(name)))("refuses a %s whose comparison key would not fit its column", (_, [, schema, build]) => {
    // NFKC turns this one code point into 18.
    expect(accepts(schema, build(`${"\ufdfa".repeat(26)}${"a".repeat(12)}`))).toBe(true);
    expect(accepts(schema, build(`${"\ufdfa".repeat(26)}${"a".repeat(13)}`))).toBe(false);
    expect(accepts(schema, build("\ufdfa".repeat(27)))).toBe(false);
  });

  it("trims lines, names and reasons, and keeps text of several lines as typed", () => {
    expect(clients.clientRecordCreateRequestSchema.parse({ name: " Toko ", servicePackage: " Care ", notes: " a\n" })).toEqual({ name: "Toko", servicePackage: "Care", notes: " a\n" });
    expect(clients.clientContactCreateRequestSchema.parse({ name: "Citra", email: " citra@example.test " }).email).toBe("citra@example.test");
    expect(requests.intakeItemCreateRequestSchema.parse({ kind: "idea", title: " Shop ", sourceRef: " Call " })).toEqual({ kind: "idea", title: "Shop", sourceRef: "Call" });
    expect(requests.scopeChangeCreateRequestSchema.parse({ ...f.scopeChangeRequest, reason: ` ${"r".repeat(500)}\n` }).reason).toBe("r".repeat(500));
    expect(views.savedViewCreateRequestSchema.parse({ surface: "projects", name: " Mine ", filters: {} }).name).toBe("Mine");
  });

  const IDS: [string, z.ZodType, (id: unknown) => object][] = [
    ["client of a project", ...at("client: link", "clientId", 0)],
    ["project of a new request", ...at("request: create", "projectId")],
    ["client of a new request", ...at("request: create", "clientId")],
    ["project of a request", ...at("request: update", "projectId")],
    ["client of a request", ...at("request: update", "clientId")],
    ["project filter of requests", ...at("request: list query", "projectId")],
    ["client filter of requests", ...at("request: list query", "clientId")],
    ["linked task", ...at("request: accept", "taskId")],
    ["project filter of a view", views.savedViewRequestFiltersSchema, (projectId) => ({ projectId })],
    ["client filter of a view", views.savedViewRequestFiltersSchema, (clientId) => ({ clientId })],
    ["team filter of a run view", views.savedViewRunFiltersSchema, (teamId) => ({ scopeType: "team", teamId })],
    ["project filter of a run view", views.savedViewRunFiltersSchema, (projectId) => ({ scopeType: "project", projectId })],
    ["template filter of a run view", views.savedViewRunFiltersSchema, (workflowId) => ({ workflowId })],
  ];
  it.each(IDS)("takes only a real id of at most 128 characters as %s", (_, schema, build) => {
    expect(accepts(schema, build("i".repeat(128)))).toBe(true);
    for (const id of ["i".repeat(129), "", "   ", 7]) expect(accepts(schema, build(id)), JSON.stringify(id)).toBe(false);
  });

  it.each([
    ["clients", clients.clientRecordListQuerySchema],
    ["requests", requests.intakeItemListQuerySchema],
    ["a project view", views.savedViewProjectFiltersSchema],
    ["a request view", views.savedViewRequestFiltersSchema],
    ["a run view", views.savedViewRunFiltersSchema],
  ] as [string, z.ZodType][])("bounds the search text of %s at 120 characters", (_, schema) => {
    expect(accepts(schema, { q: "q".repeat(120) })).toBe(true);
    expect(accepts(schema, { q: "q".repeat(121) })).toBe(false);
  });
});

describe("commands", () => {
  const COMMANDS = Object.entries(FIXTURES).filter(([, [, ...values]]) => values.every((value) => "expectedVersion" in value));

  it("knows every command that sends a version", () => {
    expect(COMMANDS.map(([name]) => name)).toEqual([
      "client: update", "client: versioned", "client: change contact", "client: remove contact", "client: link",
      "request: update", "request: transition", "request: accept", "request: propose", "request: decision",
      "view: update", "view: delete",
    ]);
  });

  it.each(COMMANDS)("%s takes a whole version from 1", (_, [schema, ...values]) => {
    for (const value of values) {
      for (const expectedVersion of [0, -1, 1.5, "1", 2 ** 53, null, undefined]) {
        expect(issuePaths(schema, { ...value, expectedVersion }), String(expectedVersion)).toHaveProperty("expectedVersion");
      }
    }
  });

  it.each(["client: create", "client: add contact", "request: create", "view: create", "export: create"])("%s has no version to send", (name) => {
    const [schema, value] = FIXTURES[name]!;
    expect(accepts(schema, { ...value, ...VERSION })).toBe(false);
  });

  it.each([
    ["client", clients.clientRecordUpdateRequestSchema, VERSION],
    ["contact", clients.clientContactUpdateRequestSchema, VERSION],
    ["request", requests.intakeItemUpdateRequestSchema, VERSION],
    ...f.SURFACES.map((surface) => [`view of ${surface}`, views.savedViewUpdateRequestSchema, { surface, ...VERSION }]),
  ] as [string, z.ZodType, object][])("refuses to change nothing about a %s", (_, schema, value) => {
    expect(issuePaths(schema, value)).toEqual({ "": ["Change at least one field."] });
  });

  it.each([
    "GET /api/v1/clients",
    "POST /api/v1/clients",
    "GET /api/v1/clients/:clientId",
    "PATCH /api/v1/clients/:clientId",
    "POST /api/v1/clients/:clientId/archive",
    "POST /api/v1/clients/:clientId/unarchive",
    "POST /api/v1/clients/:clientId/contacts",
    "PATCH /api/v1/clients/:clientId/contacts/:contactId",
    "DELETE /api/v1/clients/:clientId/contacts/:contactId",
    "GET /api/v1/projects/:projectId/client-record",
    "PUT /api/v1/projects/:projectId/client-record",
    "GET /api/v1/requests",
    "POST /api/v1/requests",
    "GET /api/v1/requests/:requestId",
    "PATCH /api/v1/requests/:requestId",
    "POST /api/v1/requests/:requestId/transitions",
    "POST /api/v1/requests/:requestId/accept",
    "POST /api/v1/requests/:requestId/scope-changes",
    "POST /api/v1/scope-changes/:scopeChangeId/decision",
    "GET /api/v1/saved-views",
    "POST /api/v1/saved-views",
    "PATCH /api/v1/saved-views/:viewId",
    "DELETE /api/v1/saved-views/:viewId",
    "POST /api/v1/exports",
  ])("opens %s to no token scope", (route) => {
    expect(patRouteAccess(route)).toBeNull();
  });
});
