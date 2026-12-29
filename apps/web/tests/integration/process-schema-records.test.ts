import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { client, clientContact, intakeItem, project, savedView, scopeChange } from "../../src/db/schema";
import {
  AT,
  DIRECTOR,
  OWNER,
  STAFF,
  checksOfTimeColumns,
  dateCases,
  declaredChecks,
  declaredForeignKeys,
  expectCheckRefusal,
  expectForeignKeyRefusal,
  expectRefused,
  explain,
  flipCases,
  forEachTable,
  insertRow,
  limitCases,
  listForeignKeys,
  listKeys,
  listNullable,
  positiveIntegerCases,
  readRows,
  refusedBy,
  seedProcessRows,
  timestampCases,
  type CheckCase,
  type ForeignKeyCase,
  type Row,
  type TextLimit,
} from "../helpers/db-process-rows";

// TASK-135 clients, requests, scope changes and saved views
// (0010_process_schema.sql, AC-19): every invalid row is refused by a named
// CHECK, a UNIQUE or a FOREIGN KEY constraint, below the guard (TASK-136) and
// the services. The probes are compared with what the migration declares, so a
// new constraint cannot stay untested.

const TABLES = ["client", "client_contact", "intake_item", "scope_change", "saved_view"] as const;
const REMOVED: Row = { status: "removed", name: "Removed contact" };
const DECIDED_VALUES = { decided_at: AT, decided_by_user_id: DIRECTOR };
const DECIDED: Row = DECIDED_VALUES;
const NOT_DECIDED: Row = { decided_at: null, decided_by_user_id: null };
const IN_SCOPE: Row = { status: "in_scope", project_id: "project-1", task_id: "task-1", ...DECIDED };
const REJECTED: Row = { status: "rejected", decision_reason: "Not now", ...DECIDED };
/** The valid columns of a request and of a scope change in each state. */
const REQUEST_STATES: Row[] = [
  { status: "captured", project_id: "project-1" },
  { status: "triage", project_id: "project-1" },
  { status: "out_of_scope", project_id: "project-1" },
  IN_SCOPE,
  { ...REJECTED, project_id: "project-1" },
];
const APPROVED_CHANGE: Row = { status: "approved", approved_baseline_version: 2, ...DECIDED };
const REJECTED_CHANGE: Row = { status: "rejected", decided_reason: "Too expensive", ...DECIDED };
const CHANGE_STATES: Row[] = [{}, APPROVED_CHANGE, REJECTED_CHANGE];

beforeEach(seedProcessRows);

describe("0010 client and request tables, keys and defaults", () => {
  it("declares every unique key and index on its columns, three of them only for live rows", async () => {
    expect(await forEachTable(TABLES, listKeys)).toEqual({
      client: [
        "c unique name_normalized WHERE \"status\" = 'active'",
        "index last_mutation_id",
        "index status,name_normalized,id",
        "pk unique id",
      ],
      client_contact: ["index client_id,status,name", "index last_mutation_id", "pk unique id"],
      intake_item: [
        "c unique id,project_id",
        "index captured_by_user_id,updated_at,id",
        "index client_id",
        "index last_mutation_id",
        "index project_id,status,updated_at,id",
        "index status,updated_at,id",
        "index task_id",
        "pk unique id",
      ],
      scope_change: [
        "c unique intake_item_id WHERE \"status\" IN ('proposed', 'approved')",
        "c unique intake_item_id,id",
        "index last_mutation_id",
        "index project_id,status,created_at,id",
        "pk unique id",
      ],
      saved_view: [
        "c unique user_id,surface,name_normalized WHERE \"status\" = 'active'",
        "index last_mutation_id",
        "pk unique id",
      ],
    });
  });

  it("declares every foreign key, a scope change inside the project of its request and baseline", async () => {
    expect(await forEachTable(TABLES, listForeignKeys)).toEqual({
      client: ["created_by_user_id -> user.id"],
      client_contact: ["client_id -> client.id"],
      intake_item: [
        "captured_by_user_id -> user.id",
        "client_id -> client.id",
        "decided_by_user_id -> user.id",
        "project_id -> project.id",
        "task_id -> task.id",
      ],
      scope_change: [
        "decided_by_user_id -> user.id",
        "intake_item_id,project_id -> intake_item.id,project_id",
        "project_id -> project.id",
        "project_id,base_baseline_version -> project_baseline.project_id,baseline_version",
        "proposed_by_user_id -> user.id",
      ],
      saved_view: ["user_id -> user.id"],
    });
    expect(await listForeignKeys("project")).toContain("client_id -> client.id");
  });

  it("leaves only the optional columns nullable", async () => {
    expect(await forEachTable(TABLES, listNullable)).toEqual({
      client: ["contract_start_on", "contract_end_on", "last_mutation_id"],
      client_contact: ["last_mutation_id"],
      intake_item: [
        "source_ref",
        "project_id",
        "client_id",
        "task_id",
        "decision_reason",
        "decided_at",
        "decided_by_user_id",
        "last_mutation_id",
      ],
      scope_change: [
        "base_baseline_version",
        "decided_at",
        "decided_by_user_id",
        "decided_reason",
        "approved_baseline_version",
        "last_mutation_id",
      ],
      saved_view: ["last_mutation_id"],
    });
    expect(await listNullable("project")).toContain("client_id");
  });

  it("applies the defaults and reads every row back through Drizzle", async () => {
    const db = createDb(env.DB);
    const now = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const root = { version: 1, lastMutationId: null, createdAt: now, updatedAt: now };

    const record = { id: "client-p", name: "Client P", nameNormalized: "client p", createdByUserId: OWNER };
    expect(await db.insert(client).values(record).returning()).toEqual([
      {
        ...record,
        status: "active",
        contractReference: "",
        contractStartOn: null,
        contractEndOn: null,
        servicePackage: "",
        scopeSummary: "",
        notes: "",
        ...root,
      },
    ]);
    const contact = { id: "contact-p", clientId: "client-p", name: "Contact P" };
    expect(await db.insert(clientContact).values(contact).returning()).toEqual([
      { ...contact, roleTitle: "", email: "", phone: "", status: "active", ...root },
    ]);
    const request = {
      id: "intake-p",
      kind: "idea" as const,
      title: "Idea",
      titleNormalized: "idea",
      projectId: "project-1",
      capturedByUserId: STAFF,
    };
    expect(await db.insert(intakeItem).values(request).returning()).toEqual([
      {
        ...request,
        stateVersion: 1,
        description: "",
        sourceRef: null,
        clientId: null,
        status: "captured",
        taskId: null,
        decisionReason: null,
        decidedAt: null,
        decidedByUserId: null,
        ...root,
      },
    ]);
    const change = {
      id: "scope-p",
      intakeItemId: "intake-p",
      projectId: "project-1",
      scheduleImpactDays: 0,
      costImpactIdr: 0,
      reason: "More work",
      proposedByUserId: DIRECTOR,
    };
    expect(await db.insert(scopeChange).values(change).returning()).toEqual([
      {
        ...change,
        status: "proposed",
        baseBaselineVersion: null,
        addMilestonesJson: "[]",
        excludeMilestoneIdsJson: "[]",
        decidedAt: null,
        decidedByUserId: null,
        decidedReason: null,
        approvedBaselineVersion: null,
        ...root,
      },
    ]);
    const view = {
      id: "view-p",
      userId: STAFF,
      surface: "requests" as const,
      name: "Mine",
      nameNormalized: "mine",
      filtersJson: '{"status":["triage"]}',
    };
    expect(await db.insert(savedView).values(view).returning()).toEqual([{ ...view, status: "active", ...root }]);

    const projects = await db.select({ id: project.id, clientId: project.clientId }).from(project);
    expect(projects).toEqual([
      { id: "project-1", clientId: null },
      { id: "project-2", clientId: null },
    ]);
  });
});

describe("0010 client and request unique keys and foreign keys", () => {
  it("keeps one active client per name; an archived one frees it", async () => {
    const reason = /UNIQUE constraint failed: client\.name_normalized/;
    await insertRow("client");
    await expectRefused(() => insertRow("client", { id: "client-again" }), reason);
    await insertRow("client", { id: "client-archived", status: "archived" });
    await insertRow("client", { id: "client-archived-too", status: "archived" });
    // Restoring one onto a used name is refused the same way.
    await expectRefused(
      () => env.DB.prepare("UPDATE client SET status = 'active' WHERE id = 'client-archived'").run(),
      reason,
    );
  });

  it("keeps one open or approved scope change per request", async () => {
    const reason = /UNIQUE constraint failed: scope_change\.intake_item_id(?!,)/;
    await insertRow("scope_change", { id: "scope-rejected", ...REJECTED_CHANGE });
    await insertRow("scope_change");
    await expectRefused(() => insertRow("scope_change", { id: "scope-again" }), reason);
    await expectRefused(() => insertRow("scope_change", { id: "scope-again", ...APPROVED_CHANGE }), reason);
    await insertRow("scope_change", { id: "scope-rejected-too", ...REJECTED_CHANGE });
    await env.DB.prepare(
      `UPDATE scope_change SET status = 'approved', approved_baseline_version = 2, decided_at = '${AT}',
         decided_by_user_id = '${DIRECTOR}' WHERE id = 'scope-new'`,
    ).run();
    await expectRefused(() => insertRow("scope_change", { id: "scope-again" }), reason);
  });

  it("keeps one active view per person, list and name; a deleted one frees it", async () => {
    await insertRow("saved_view");
    await expectRefused(
      () => insertRow("saved_view", { id: "view-again" }),
      /UNIQUE constraint failed: saved_view\.user_id, saved_view\.surface, saved_view\.name_normalized/,
    );
    await insertRow("saved_view", { id: "view-deleted", status: "deleted" });
    await insertRow("saved_view", { id: "view-deleted-too", status: "deleted" });
    await insertRow("saved_view", { id: "view-other-list", surface: "requests" });
    await insertRow("saved_view", { id: "view-other-person", user_id: DIRECTOR });
  });

  const FOREIGN_KEY_CASES: ForeignKeyCase[] = [
    ["client", "created_by_user_id", { created_by_user_id: "missing" }],
    ["client_contact", "client_id", { client_id: "missing" }],
    ["intake_item", "project_id", { project_id: "missing" }],
    ["intake_item", "client_id", { client_id: "missing" }],
    ["intake_item", "task_id", { ...IN_SCOPE, task_id: "missing" }],
    ["intake_item", "decided_by_user_id", { ...REJECTED, decided_by_user_id: "missing" }],
    ["intake_item", "captured_by_user_id", { captured_by_user_id: "missing" }],
    ["scope_change", "project_id", { project_id: "missing", base_baseline_version: null }],
    // The project exists, but the request belongs to another one.
    ["scope_change", "intake_item_id,project_id", { project_id: "project-2" }],
    ["scope_change", "project_id,base_baseline_version", { base_baseline_version: 2 }],
    ["scope_change", "proposed_by_user_id", { proposed_by_user_id: "missing" }],
    ["scope_change", "decided_by_user_id", { ...REJECTED_CHANGE, decided_by_user_id: "missing" }],
    ["saved_view", "user_id", { user_id: "missing" }],
  ];

  it.each(FOREIGN_KEY_CASES)("refuses a %s row whose %s names nothing", async (table, _columns, overrides) => {
    await expectForeignKeyRefusal(table, overrides);
  });

  it("probes every foreign key the migration declares", async () => {
    expect(FOREIGN_KEY_CASES.map(([table, columns]) => `${table}.${columns}`).sort()).toEqual(
      await declaredForeignKeys(TABLES),
    );
  });

  it("fixes the project of a request once a scope change points at it", async () => {
    const move = (id: string) => env.DB.prepare(`UPDATE intake_item SET project_id = 'project-2' WHERE id = '${id}'`).run();
    await expectRefused(() => move("intake-1"), /FOREIGN KEY constraint failed/);
    await move("intake-2");
  });

  it("points a project only at an existing client, which then cannot be deleted", async () => {
    const link = (clientId: string) =>
      env.DB.prepare(`UPDATE project SET client_id = '${clientId}' WHERE id = 'project-1'`).run();
    await expectRefused(() => link("missing"), /FOREIGN KEY constraint failed/);
    await link("client-1");
    await expectRefused(
      () => env.DB.prepare("DELETE FROM client WHERE id = 'client-1'").run(),
      /FOREIGN KEY constraint failed/,
    );
  });
});

const LIMITS: TextLimit[] = [
  ["client", "name", 1, 120],
  ["client", "name_normalized", 1, 480],
  ["client", "contract_reference", 0, 120],
  ["client", "service_package", 0, 500],
  ["client", "scope_summary", 0, 4000],
  ["client", "notes", 0, 4000],
  ["client_contact", "name", 1, 120],
  ["client_contact", "role_title", 0, 120],
  ["client_contact", "email", 0, 254],
  ["client_contact", "phone", 0, 40],
  ["intake_item", "title", 1, 120],
  ["intake_item", "title_normalized", 1, 480],
  ["intake_item", "description", 0, 4000],
  ["intake_item", "source_ref", 1, 500],
  ["intake_item", "decision_reason", 1, 500, REJECTED],
  ["scope_change", "reason", 1, 500],
  ["scope_change", "decided_reason", 1, 500, REJECTED_CHANGE],
  ["saved_view", "name", 1, 80],
  ["saved_view", "name_normalized", 1, 480],
];

const CHECK_CASES: CheckCase[] = [
  ...limitCases(LIMITS),
  ...TABLES.flatMap((table) => timestampCases(table, { created_at: {}, updated_at: {} })),
  ...timestampCases("intake_item", { decided_at: REJECTED }),
  ...timestampCases("scope_change", { decided_at: REJECTED_CHANGE }),
  ...dateCases("client", "contract_start_on"),
  ...dateCases("client", "contract_end_on"),
  ...(["client", "client_contact", "scope_change", "saved_view"] as const).flatMap((table) =>
    positiveIntegerCases(table, "version"),
  ),

  refusedBy("client", "status", { status: "deleted" }),
  refusedBy("client", "contract_date_order", { contract_start_on: "2026-12-28", contract_end_on: "2026-12-27" }),

  refusedBy("client_contact", "status", { status: "deleted" }),
  refusedBy("client_contact", "removed", { ...REMOVED, email: "contact@example.test" }),
  refusedBy("client_contact", "removed", { ...REMOVED, phone: "000" }),
  refusedBy("client_contact", "removed", { ...REMOVED, role_title: "Lead" }),
  refusedBy("client_contact", "removed", { status: "removed" }),

  refusedBy("intake_item", "state_version", { state_version: 2 }),
  ...positiveIntegerCases("intake_item", "state_version"),
  // `state_version` <= `version` fails first for a number below 1, so the version is text or a fraction here.
  ...[1.5, "many"].map((version) => refusedBy("intake_item", "version", { version })),
  refusedBy("intake_item", "kind", { kind: "bug" }),
  refusedBy("intake_item", "status", { status: "converted" }),
  refusedBy("intake_item", "project", { ...IN_SCOPE, project_id: null }),
  refusedBy("intake_item", "project", { status: "out_of_scope" }),
  ...flipCases("intake_item", "task", REQUEST_STATES, { task_id: "task-1" }),
  ...flipCases("intake_item", "decision_reason", REQUEST_STATES, { decision_reason: "Not now" }),
  ...flipCases("intake_item", "decided", REQUEST_STATES, DECIDED_VALUES),
  // Both at once, which leaves the pair whole.
  ...REQUEST_STATES.map((state) =>
    refusedBy("intake_item", "decided", { ...state, ...(state.decided_at == null ? DECIDED : NOT_DECIDED) }),
  ),

  refusedBy("scope_change", "status", { status: "withdrawn" }),
  ...positiveIntegerCases("scope_change", "base_baseline_version"),
  ...[-3651, 3651, 0.5, "soon"].map((days) =>
    refusedBy("scope_change", "schedule_impact_days", { schedule_impact_days: days }),
  ),
  ...[2_500_000.5, -0.5, "2.500.000", Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1].map((amount) =>
    refusedBy("scope_change", "cost_impact_idr", { cost_impact_idr: amount }),
  ),
  ...["", "[", "{}", JSON.stringify(Array.from({ length: 21 }, () => ({})))].map((json) =>
    refusedBy("scope_change", "add_milestones_json", { add_milestones_json: json }),
  ),
  ...["", "[", "{}"].map((json) =>
    refusedBy("scope_change", "exclude_milestone_ids_json", { exclude_milestone_ids_json: json }),
  ),
  ...flipCases("scope_change", "decided", CHANGE_STATES, DECIDED_VALUES),
  ...CHANGE_STATES.map((state) =>
    refusedBy("scope_change", "decided", { ...state, ...(state.decided_at == null ? DECIDED : NOT_DECIDED) }),
  ),
  ...flipCases("scope_change", "decided_reason", CHANGE_STATES, { decided_reason: "Fine" }),
  ...flipCases("scope_change", "approved_baseline_version", CHANGE_STATES, { approved_baseline_version: 2 }),
  refusedBy("scope_change", "approved_baseline_version", { ...APPROVED_CHANGE, approved_baseline_version: 3 }),
  refusedBy("scope_change", "approved_baseline_version", { ...APPROVED_CHANGE, base_baseline_version: null }),

  refusedBy("saved_view", "surface", { surface: "tasks" }),
  ...["", "{", "[]", JSON.stringify({ q: "x".repeat(1993) })].map((json) =>
    refusedBy("saved_view", "filters_json", { filters_json: json }),
  ),
  refusedBy("saved_view", "status", { status: "archived" }),
];

describe("0010 client and request checks", () => {
  it.each(CHECK_CASES)("refuses a %s row through %s: %s", async (...checkCase) => {
    await expectCheckRefusal(checkCase);
  });

  it("probes every CHECK the migration declares, one of them per instant and date column", async () => {
    const probed = [...new Set(CHECK_CASES.map(([, constraint]) => constraint))].sort();
    expect(probed).toEqual(await declaredChecks(TABLES));
    expect(probed).toEqual(expect.arrayContaining(await checksOfTimeColumns(TABLES)));
  });

  it.each(LIMITS)("accepts a %s row with a %s at its limit", async (table, column, _min, max, row) => {
    await insertRow(table, { ...row, [column]: "😀".repeat(max) });
    expect(await readRows(`SELECT COUNT(*) AS value FROM ${table} WHERE length(${column}) = ${String(max)}`)).toEqual([
      { value: 1 },
    ]);
  });

  it("accepts every state of a request and a removed contact", async () => {
    await insertRow("client", { contract_start_on: "2026-12-27", contract_end_on: "2026-12-27" });
    await insertRow("client_contact", REMOVED);
    await insertRow("intake_item", { client_id: "client-1" });
    await insertRow("intake_item", { id: "intake-triage", status: "triage", kind: "idea" });
    await insertRow("intake_item", { id: "intake-in", ...IN_SCOPE, state_version: 2, version: 3 });
    await insertRow("intake_item", { id: "intake-rejected", ...REJECTED });
    await insertRow("saved_view", { filters_json: JSON.stringify({ q: "x".repeat(1992) }) });
    expect(await readRows("SELECT status, COUNT(*) AS value FROM intake_item GROUP BY status ORDER BY status")).toEqual([
      { status: "captured", value: 1 },
      { status: "in_scope", value: 1 },
      { status: "out_of_scope", value: 2 },
      { status: "rejected", value: 1 },
      { status: "triage", value: 1 },
    ]);
  });

  it("stores a negative amount, both ends of the safe range and a change without a baseline exactly", async () => {
    const amounts = [-2_500_000, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
    for (const [index, amount] of amounts.entries()) {
      await insertRow("scope_change", {
        id: `scope-${String(index)}-amount`,
        ...REJECTED_CHANGE,
        cost_impact_idr: amount,
        schedule_impact_days: index === 0 ? -3650 : 3650,
        add_milestones_json: JSON.stringify(Array.from({ length: 20 }, () => ({}))),
      });
    }
    // A retainer has no baseline, so its approval names none.
    await insertRow("scope_change", { ...APPROVED_CHANGE, base_baseline_version: null, approved_baseline_version: null });
    const rows = await readRows<{ amount: number }>(
      "SELECT cost_impact_idr AS amount FROM scope_change WHERE id LIKE '%-amount' ORDER BY id",
    );
    expect(rows.map((row) => row.amount)).toEqual(amounts);
  });
});

describe("0010 client and request query plans", () => {
  it.each([
    [
      "active clients",
      "SELECT id FROM client WHERE status = 'active' ORDER BY name_normalized, id",
      "client_status_name_normalized_id_idx (status=?)",
    ],
    [
      "contacts of a client",
      "SELECT id FROM client_contact WHERE client_id = 'x' AND status = 'active' ORDER BY name",
      "client_contact_client_id_status_name_idx (client_id=? AND status=?)",
    ],
    ["projects of a client", "SELECT id FROM project WHERE client_id = 'x'", "project_client_id_idx (client_id=?)"],
    [
      "open requests of a project",
      "SELECT id FROM intake_item WHERE project_id = 'x' AND status = 'triage' ORDER BY updated_at DESC, id DESC",
      "intake_item_project_id_status_updated_at_id_idx (project_id=? AND status=?)",
    ],
    [
      "requests of a person",
      "SELECT id FROM intake_item WHERE captured_by_user_id = 'x' ORDER BY updated_at DESC, id DESC",
      "intake_item_captured_by_user_id_updated_at_id_idx (captured_by_user_id=?)",
    ],
    [
      "open requests of everyone",
      "SELECT id FROM intake_item WHERE status = 'triage' ORDER BY updated_at DESC, id DESC",
      "intake_item_status_updated_at_id_idx (status=?)",
    ],
    ["requests of a client", "SELECT id FROM intake_item WHERE client_id = 'x'", "intake_item_client_id_idx (client_id=?)"],
    ["request of a task", "SELECT id FROM intake_item WHERE task_id = 'x'", "intake_item_task_id_idx (task_id=?)"],
    [
      "scope changes of a project",
      "SELECT id FROM scope_change WHERE project_id = 'x' AND status = 'proposed' ORDER BY created_at DESC, id DESC",
      "scope_change_project_id_status_created_at_id_idx (project_id=? AND status=?)",
    ],
  ])("reads the %s through its index, without a scan or a sort", async (_label, sql, index) => {
    expect(await explain(sql)).toMatch(/^SEARCH [^|]+$/);
    expect(await explain(sql)).toContain(index);
  });
});
