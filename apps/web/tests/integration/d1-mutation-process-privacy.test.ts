import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GUARDED_RESOURCE_TABLES, type GuardedResourceTable } from "../../src/db/guarded-columns";
import { runGuardedComposite, runGuardedCreate, runGuardedMutation, type GuardedMutationResult } from "../../src/lib/guarded-mutation";
import {
  AT, FILE, PAYLOAD_MISMATCH, RUN, STEP_1, STEP_2, acceptCommand, compositeCommand, createCommand, newRow, refused, run, runEvent, seedProcessGuardFixture, setColumns, snapshot, stepOf, updateCommand,
} from "../helpers/db-mutation-process-fixture";
import type { Row } from "../helpers/db-process-rows";

// TASK-136 clause 5 (`KP-R5`): a text planted in every column that a person can
// type into, and a planted amount, written by create, update, child and
// companion, reach neither the audit log nor the outbox, a receipt or a log.

const PLANT = "zqplant";
const AMOUNT = 987_654_321;
const ROLES = '["director"]';
const DAY = "2027-01-04";

interface Spec { unauditedColumns?: readonly string[]; children?: Record<string, Spec> }
const GUARD = GUARDED_RESOURCE_TABLES as unknown as Record<string, Spec>;

/** Every hidden column of the guard for the tables of Batch 06 and the plan reason: `root.column` or `root > child.column`. */
const hidden = Object.entries(GUARD).flatMap(([root, spec]) => {
  const own = ["personal_access_token", "message"].includes(root) ? [] : (spec.unauditedColumns ?? []).map((column) => `${root}.${column}`);
  return [...own, ...Object.entries(spec.children ?? {}).flatMap(([child, { unauditedColumns = [] }]) => unauditedColumns.map((column) => `${root} > ${child}.${column}`))];
}).sort();

/** The planted value of a column, in a form its CHECK accepts. */
function planted(column: string): string | number {
  if (column === "cost_impact_idr") return AMOUNT;
  // The one list of which the table fixes every value; the test looks for the list and for its name.
  if (column === "approver_roles_json") return ROLES;
  if (column.endsWith("_json")) return column === "filters_json" ? `{"q":"${PLANT}"}` : `["${PLANT}"]`;
  return column === "url" ? `https://example.test/${PLANT}` : `${PLANT} ${column}`.slice(0, 40);
}
const plant = (...columns: string[]): Row => Object.fromEntries(columns.map((column) => [column, planted(column)]));
const child = (table: string, values: Row) => ({ kind: "insert", table, values });
const NAMES = ["name", "name_normalized"];
const TITLES = ["title", "title_normalized"];
const CONTRACT = ["contract_reference", "service_package", "scope_summary", "notes"];
const CONTACT = ["name", "role_title", "email", "phone"];
const REQUEST = [...TITLES, "description", "source_ref"];
const CHANGE = ["cost_impact_idr", "reason", "add_milestones_json", "exclude_milestone_ids_json"];

const update = (table: GuardedResourceTable, id: string, changes: Row, children?: readonly object[]) => () => updateCommand("directorA", table, id, changes, { children });
const create = (table: GuardedResourceTable, scope: "projectA" | "teamA" | null, values: Row, children?: readonly object[]) => () => createCommand("directorA", table, newRow(table, scope, values), { children });
const decided = { decided_at: AT, decided_by_user_id: "directorA" };

const WRITES: Record<string, () => object> = {
  "a new document": create("document", "projectA", plant(...TITLES), [child("document_revision", { revision: 1, restored_from_version: null, ...plant("title", "body_markdown") })]),
  "a changed document": update("document", "projectA_draft", { ...plant(...TITLES), current_revision: 2, published_version: 1, published_revision: 2 }, [
    child("document_revision", { revision: 2, restored_from_version: null, ...plant("title", "body_markdown") }),
    child("document_publication", { version: 1, revision: 2, ...plant(...TITLES, "change_note", "search_text", "excerpt") }),
  ]),
  "an attachment": update("document", "projectA_draft", { review_due_on: DAY }, [child("document_attachment", { id: "attached", file_revision_id: FILE, ...plant("label") })]),
  "a new template": create("workflow", "teamA", plant(...NAMES, "description", "draft_steps_json")),
  "a published template": update("workflow", "teamA_draft", { ...plant(...NAMES, "description", "draft_steps_json"), latest_version: 1, published_draft_revision: 1 }, [
    child("workflow_version", { version: 1, step_count: 1, ...plant(...NAMES, "description", "change_note") }),
    child("workflow_version_step", {
      id: "planted-step", version: 1, position: 1, evidence_rule: "none", due_in_days: null, doc_id: null,
      ...plant("step_key", "title", "instructions", "expected_output", "checklist_json", "approver_roles_json"),
    }),
  ]),
  "a new run": create("workflow_run", "projectA", { ...plant(...NAMES), workflow_id: "organization_published", pinned_version: 1 }),
  "a paused run": update("workflow_run", RUN, { ...plant(...NAMES), status: "paused", paused_at: AT }, [runEvent("run_paused", plant("reason"))]),
  "a skipped step with a proof and a tick": update("workflow_run_step", STEP_1, { status: "skipped", ...plant("skip_reason") }, [
    child("workflow_step_evidence", { id: "planted-proof", kind: "external_url", file_revision_id: null, ...plant("url", "label") }),
    child("workflow_run_step_check", plant("item_key")),
  ]),
  "a removed tick": update("workflow_run_step", STEP_2, { due_on: DAY }, [{ kind: "delete", table: "workflow_run_step_check", where: plant("item_key") }]),
  "a new client": create("client", null, plant(...NAMES, ...CONTRACT)),
  "a changed client": update("client", "acme", plant(...NAMES, ...CONTRACT)),
  "a new contact": create("client_contact", null, { client_id: "acme", ...plant(...CONTACT) }),
  "a changed contact": update("client_contact", "contact", plant(...CONTACT)),
  "a new request": create("intake_item", null, plant(...REQUEST)),
  "a rejected request": update("intake_item", "triage", { ...plant(...REQUEST, "decision_reason"), status: "rejected", ...decided }),
  "a new view": create("saved_view", null, plant(...NAMES, "filters_json")),
  "a changed view": update("saved_view", "view", plant(...NAMES, "filters_json")),
  "a proposed scope change and its request": () =>
    createCommand("directorA", "scope_change", newRow("scope_change", "projectA", { intake_item_id: "triage", ...plant(...CHANGE) }), {
      companion: stepOf("intake_item", "triage", { ...plant(...REQUEST), status: "out_of_scope" }),
    }),
  "a decided scope change with its plan": () =>
    compositeCommand("directorA", [
      stepOf("scope_change", "change", { status: "approved", approved_baseline_version: 2, ...decided }),
      stepOf("project", "projectA", { needs_owner: 0 }, { children: [child("project_baseline", { id: "plan-2", ...plant("reason") })] }),
    ]),
  "a rejected scope change": update("scope_change", "change", { status: "rejected", ...decided, ...plant("decided_reason") }),
};

/** Writes without a hidden column, which complete the changes and the foreign keys of every root. */
const PLAIN: Record<string, () => object> = {
  "a switched module": () => updateCommand("owner", "workspace_module", "knowledge", { enabled: 1 }),
  "a withdrawn proof": () => updateCommand("staffA", "workflow_step_evidence", "proof-1", { status: "withdrawn", withdrawn_at: AT, withdrawn_by_user_id: "staffA" }),
  "a moved document with another owner": update("document", "projectA_draft", { parent_document_id: null, owner_user_id: "staffA" }),
  "a linked task": update("document", "projectA_draft", { review_due_on: DAY }, [child("document_task", { task_id: "task-a" })]),
  "a run with another owner": update("workflow_run", RUN, { owner_user_id: "directorA" }, [
    { kind: "insert", table: "notification", values: { recipient_user_id: "both", kind: "workflow_step_assigned", workflow_run_step_id: STEP_1 } },
  ]),
  "a step of another person": update("workflow_run_step", STEP_1, { assignee_user_id: "both" }),
  "a new request with a project and a client": create("intake_item", null, { project_id: "projectA", client_id: "acme" }),
  "a request with another project and client": () => updateCommand("owner", "intake_item", "none_byAuthor", { project_id: "projectB", client_id: "acme" }),
  "an accepted request": () => acceptCommand("directorA"),
};

type Command = { resourceTable?: string; values?: object; changes?: object; children?: readonly object[]; companion?: Command; steps?: readonly Command[] };

/** The hidden columns that a command writes, named as in {@link hidden}. */
function writes({ resourceTable = "", values = {}, changes = {}, children = [], companion, steps = [] }: Command): string[] {
  return [
    ...Object.keys({ ...values, ...changes }).map((column) => `${resourceTable}.${column}`),
    ...(children as { table: string; values?: object; where?: object }[]).flatMap((entry) => Object.keys({ ...entry.values, ...entry.where }).map((column) => `${resourceTable} > ${entry.table}.${column}`)),
    ...(companion === undefined ? [] : writes(companion)),
    ...steps.flatMap(writes),
  ];
}

const send = (command: Command): Promise<GuardedMutationResult> =>
  command.steps !== undefined
    ? runGuardedComposite(env.DB, command as never)
    : command.values !== undefined
      ? runGuardedCreate(env.DB, command as never)
      : runGuardedMutation(env.DB, command as never);

const METHODS = ["log", "info", "warn", "error", "debug"] as const;
const logged: unknown[][] = [];

beforeEach(async () => {
  await seedProcessGuardFixture();
  logged.length = 0;
  for (const method of METHODS) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logged.push(args));
});
afterEach(() => vi.restoreAllMocks());

/** Everything the write left outside its own records. */
async function traces(): Promise<Record<string, Record<string, unknown>[]>> {
  const tables = ["audit_event", "outbox_event", "mutation_receipt"];
  const rows = await env.DB.batch<Record<string, unknown>>(tables.map((table) => env.DB.prepare(`SELECT * FROM ${table}`)));
  return Object.fromEntries(tables.map((table, index) => [table, rows[index]?.results ?? []]));
}

/** The new roots, written down from Register B. */
const ROOTS = [
  "client", "client_contact", "document", "intake_item", "saved_view", "scope_change", "workflow", "workflow_run", "workflow_run_step", "workflow_step_evidence", "workspace_module",
];

/** The one outbox payload that each new root of a command may leave: the names it writes, worked out from the command alone. */
function outboxOf({ resourceTable = "", values, changes, children = [], companion, steps = [] }: Command, companionOf?: string): { root: string; how: string; payload: object }[] {
  const columns = Object.keys({ ...values, ...changes });
  // The guard names the new task of an accepted request by itself.
  if (companionOf === "task") columns.push("task_id");
  const payload = { children: [...new Set((children as { table: string }[]).map(({ table }) => table))].sort(), columns: columns.sort() };
  return [
    ...(ROOTS.includes(resourceTable) ? [{ root: resourceTable, how: values === undefined ? "update" : "create", payload }] : []),
    ...(companion === undefined ? [] : outboxOf(companion, resourceTable)),
    ...steps.flatMap((step) => outboxOf(step)),
  ];
}
const ALL_WRITES = { ...WRITES, ...PLAIN };

describe("the outbox of a new root", () => {
  it("is checked for a change and for every create of all of them", () => {
    const seen = new Set(Object.values(ALL_WRITES).flatMap((command) => outboxOf(command() as Command)).map(({ root, how }) => `${how} ${root}`));
    // Rows of these three are made as children, or by the migration.
    const neverCreated = ["workflow_run_step", "workflow_step_evidence", "workspace_module"];
    const wanted = ROOTS.flatMap((root) => [`update ${root}`, ...(neverCreated.includes(root) ? [] : [`create ${root}`])]);
    expect(wanted.filter((entry) => !seen.has(entry))).toEqual([]);
  });

  it.each(Object.entries(ALL_WRITES))("holds the names of columns and child tables only: %s", async (_title, command) => {
    expect(await send(command() as Command)).toMatchObject({ ok: true });
    const { results } = await env.DB.prepare("SELECT resource_type, payload_json FROM outbox_event").all<{ resource_type: string; payload_json: string }>();
    const left = results.filter((row) => ROOTS.includes(row.resource_type)).map((row) => ({ root: row.resource_type, payload: JSON.parse(row.payload_json) as object }));
    const byRoot = (one: { root: string }, other: { root: string }) => one.root.localeCompare(other.root);
    expect(left.sort(byRoot)).toEqual(outboxOf(command() as Command).map(({ root, payload }) => ({ root, payload })).sort(byRoot));
  });
});

describe("typed text and amounts", () => {
  it("are planted in every hidden column", () => {
    const covered = new Set(Object.values(WRITES).flatMap((command) => writes(command() as Command)));
    expect(hidden).toHaveLength(55);
    expect(hidden.filter((column) => !covered.has(column))).toEqual([]);
  });

  it.each(Object.entries(WRITES))("stay out of audit, outbox, receipt and logs: %s", async (_title, command) => {
    const result = await send(command() as Command);
    expect(result).toMatchObject({ ok: true });
    const left = await traces();
    for (const [table, rows] of Object.entries(left)) {
      expect([table, rows.length > 0]).toEqual([table, true]);
    }
    const names = writes(command() as Command).filter((column) => hidden.includes(column)).map((column) => column.replace(/^.*\./, ""));
    expect(names.length).toBeGreaterThan(0);
    // Quotes inside quoted JSON lose their backslashes, so that a list is found at any depth.
    const plain = (value: unknown) => JSON.stringify(value).replaceAll("\\", "");
    const written = plain([logged, result, ...Object.values(left).flat().map((row) => [row.payload_json, row.result_json])]);
    expect(names.filter((name) => written.includes(`"${name}":`))).toEqual([]);
    const text = plain([left, logged, result]);
    expect(text).not.toContain(ROLES);
    expect(text).not.toContain(PLANT);
    expect(text).not.toContain(String(AMOUNT));
  });

  it("name the changed columns and child tables in the outbox, and nothing else", async () => {
    await send(WRITES["a changed document"]?.() as Command);
    expect(await env.DB.prepare("SELECT payload_json FROM outbox_event").first("payload_json")).toBe(
      '{"children":["document_publication","document_revision"],"columns":["current_revision","published_revision","published_version","title","title_normalized"]}',
    );
    // The audit row still says which record, versions and counts.
    expect(JSON.parse((await env.DB.prepare("SELECT payload_json FROM audit_event").first<string>("payload_json")) ?? "")).toEqual({
      expectedVersion: 1,
      changes: { current_revision: 2, published_version: 1, published_revision: 2 },
      children: [
        { kind: "insert", table: "document_revision", values: { revision: 2, restored_from_version: null } },
        { kind: "insert", table: "document_publication", values: { version: 1, revision: 2 } },
      ],
    });
  });

  it("name the columns of a new record in the outbox, and none of their values", async () => {
    await send(WRITES["a new document"]?.() as Command);
    expect(await env.DB.prepare("SELECT payload_json FROM outbox_event").first("payload_json")).toBe(
      '{"children":["document_revision"],"columns":["project_id","scope_type","team_id","title","title_normalized"]}',
    );
  });

  it.each([
    ["the client of a project", "project", "projectA", { client_id: "acme" }, "acme", ["client_id"]],
    ["the client and owner of a project", "project", "projectA", { client_id: "acme", owner_user_id: "owner" }, "acme", ["client_id", "owner_user_id"]],
    ["the project of a request", "intake_item", "none_byAuthor", { project_id: "projectB" }, "projectB", ["project_id"]],
  ] as const)("leave no ID but its own in the outbox row of a change of %s", async (_title, table, id, changes, other, columns) => {
    expect(await send(updateCommand("owner", table, id, changes) as Command)).toMatchObject({ ok: true });
    const row = await env.DB.prepare("SELECT * FROM outbox_event").first<Record<string, unknown>>();
    expect(row).toMatchObject({ resource_type: table, resource_id: id, payload_json: JSON.stringify({ children: [], columns }) });
    expect(JSON.stringify(row)).not.toContain(other);
    // The audit row, which only the audit log reads, names the project or client.
    expect(await env.DB.prepare("SELECT payload_json FROM audit_event").first("payload_json")).toContain(other);
  });

  it("keep the payload of every other project change as it was", async () => {
    await send(updateCommand("owner", "project", "projectA", { needs_owner: 1 }) as Command);
    expect(await env.DB.prepare("SELECT payload_json FROM outbox_event").first("payload_json")).toBe('{"changes":{"needs_owner":1}}');
  });

  it("are not repeated by a refused value or a broken stored rule", async () => {
    const long = PLANT.repeat(200);
    for (const [command, code] of [
      [updateCommand("directorA", "document", "projectA_draft", { title: long, title_normalized: "t" }), "VALIDATION_FAILED"],
      [updateCommand("directorA", "document", "projectA_draft", { review_due_on: DAY }, { children: [child("document_attachment", { id: "x", file_revision_id: PLANT, label: PLANT })] }), "VALIDATION_FAILED"],
      [createCommand("directorA", "client", newRow("client", null, { name: PLANT, name_normalized: "acme" })), "VALIDATION_FAILED"],
      [createCommand("directorA", "scope_change", newRow("scope_change", "projectA", { intake_item_id: "triage", cost_impact_idr: AMOUNT + 0.5 })), "VALIDATION_FAILED"],
    ] as const) {
      const before = await snapshot();
      const result = await send(command as Command);
      expect(result).toMatchObject({ ok: false, code });
      expect(await snapshot()).toEqual(before);
      expect(JSON.stringify([result, logged])).not.toContain(PLANT);
      expect(JSON.stringify([result, logged])).not.toContain(String(AMOUNT));
    }
  });

  it("still count for the payload of a retry", async () => {
    const send = (notes: string) => runGuardedMutation(env.DB, updateCommand("directorA", "client", "acme", { notes }, { key: "note" }));
    expect(await send("First")).toMatchObject({ ok: true, replayed: false });
    await refused(() => send("First"), expect.objectContaining({ ok: true, replayed: true }));
    await refused(() => send("Second"), PAYLOAD_MISMATCH);
  });

  it("are read back only from the record", async () => {
    await run("DELETE FROM scope_change");
    await setColumns("intake_item", "out", { status: "triage" });
    await send(WRITES["a proposed scope change and its request"]?.() as Command);
    expect(await env.DB.prepare("SELECT cost_impact_idr FROM scope_change").first("cost_impact_idr")).toBe(AMOUNT);
  });
});
