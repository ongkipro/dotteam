import { readFileSync } from "node:fs";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import * as businessRecords from "../../src/db/business-records-schema";
import { client } from "../../src/db/domain-schema";
import { GUARDED_RESOURCE_TABLES } from "../../src/db/guarded-columns";
import * as knowledge from "../../src/db/knowledge-schema";
import * as workflows from "../../src/db/workflow-schema";

// TASK-136 (`KP-R5`): nothing a person typed and no rupiah amount reaches the
// audit log. The list of such columns is derived from the Drizzle schema of
// migration 0010, so a new column fails here until the guard hides it.

type Table = Parameters<typeof getTableConfig>[0];
interface ColumnSpec { type: string; nullable: boolean; minLength?: number; maxLength?: number; codePoints?: true; enum?: readonly string[]; min?: number; max?: number }
interface Spec {
  columns: Record<string, ColumnSpec>;
  unauditedColumns?: readonly string[];
  derivedColumns?: Record<string, unknown>;
  outboxNamesOnly?: true | readonly string[];
  children?: Record<string, Spec>;
}
const GUARD = GUARDED_RESOURCE_TABLES as unknown as Record<string, Spec>;

const isTable = (value: unknown): value is Table => typeof value === "object" && value !== null && Symbol.for("drizzle:Name") in value;
const TABLES = new Map(
  // `client` stands next to `project`, which points at it.
  [knowledge, workflows, businessRecords, { client }]
    .flatMap((schema) => Object.values(schema) as unknown[])
    .filter(isTable)
    .map((table) => getTableConfig(table))
    .map(({ name, columns }) => [name, columns] as const),
);

/** Columns of a table that hold typed text or an amount: neither an ID, an enum, a date nor a plain number. */
const privateColumns = (table: string): string[] =>
  (TABLES.get(table) ?? [])
    .filter(({ name, columnType, enumValues }) =>
      columnType === "SQLiteText" ? !/(^id|_id|_at|_on)$/.test(name) && (enumValues ?? []).length === 0 : name.endsWith("_idr"))
    .map(({ name }) => name)
    .sort();

/** Every place where the guard writes a table of the migration: as a root, or as a child of a root. */
const places = (guard: Record<string, Spec>) =>
  Object.entries(guard).flatMap(([root, spec]) => [
    { place: root, table: root, spec },
    ...Object.entries(spec.children ?? {}).map(([child, childSpec]) => ({ place: `${root} > ${child}`, table: child, spec: childSpec })),
  ]).filter(({ table }) => TABLES.has(table));

/** Private columns a caller can write and the audit log would show, and listed columns that are not private. */
const gaps = (guard: Record<string, Spec>): string[] =>
  places(guard).flatMap(({ place, table, spec }) => {
    const listed = spec.unauditedColumns ?? [];
    const wanted = privateColumns(table).filter((column) => Object.hasOwn(spec.columns, column));
    return [
      ...wanted.filter((column) => !listed.includes(column)).map((column) => `${place}: ${column} is not hidden`),
      ...listed.filter((column) => !wanted.includes(column)).map((column) => `${place}: ${column} is not private`),
    ];
  });

describe("typed text and amounts of migration 0010", () => {
  it("reads the real schema", () => {
    expect(TABLES.size).toBe(19);
    expect(privateColumns("scope_change")).toEqual(["add_milestones_json", "cost_impact_idr", "decided_reason", "exclude_milestone_ids_json", "reason"]);
    expect(privateColumns("workflow_run_step_check")).toEqual(["item_key"]);
    expect(privateColumns("workflow_run")).toEqual(["name", "name_normalized"]);
  });

  it("covers every table of the migration, as a root or as a child", () => {
    const written = new Set(places(GUARD).map(({ table }) => table));
    expect([...TABLES.keys()].filter((table) => !written.has(table))).toEqual([]);
  });

  it("hides every such column that a caller can write, and nothing else", () => {
    expect(gaps(GUARD)).toEqual([]);
  });

  it("leaves no such column that is neither writable nor worked out by the guard", () => {
    // `workspace_module.id` names a row of the migration and is never written.
    const unknown = [...TABLES.keys()].flatMap((table) => {
      const specs = places(GUARD).filter((entry) => entry.table === table).map((entry) => entry.spec);
      return privateColumns(table)
        .filter((column) => !specs.some((spec) => Object.hasOwn(spec.columns, column) || Object.hasOwn(spec.derivedColumns ?? {}, column)))
        .map((column) => `${table}.${column}`);
    });
    expect(unknown).toEqual([]);
  });

  it("reports a column that is missing from the list, of a root and of a child, text and amount", () => {
    const { scope_change: change, document } = GUARD;
    const without = (spec: Spec | undefined, column: string): Spec => ({
      ...(spec as Spec),
      unauditedColumns: spec?.unauditedColumns?.filter((name) => name !== column),
    });
    expect(gaps({ scope_change: without(change, "cost_impact_idr") })).toEqual(["scope_change: cost_impact_idr is not hidden"]);
    const children = { document_revision: without(document?.children?.document_revision, "body_markdown") };
    expect(gaps({ document: { ...(document as Spec), children } })).toEqual(["document > document_revision: body_markdown is not hidden"]);
  });

  it("writes only names to the outbox for every new root, and for a project whose client changes", () => {
    const roots = Object.keys(GUARD).filter((table) => TABLES.has(table));
    expect(roots).toHaveLength(11);
    expect(roots.filter((table) => GUARD[table]?.outboxNamesOnly !== true)).toEqual([]);
    expect(GUARD.project?.outboxNamesOnly).toEqual(["client_id"]);
    // An approval copies the reason of the scope change there.
    expect(GUARD.project?.children?.project_baseline?.unauditedColumns).toEqual(["reason"]);
  });
});

const STRICTER_NULLS = [
  "document.published_revision",
  "document.published_version",
  "intake_item.task_id",
  "scope_change.decided_at",
  "scope_change.decided_by_user_id",
  "workflow.published_draft_revision",
  "workflow_step_evidence.withdrawn_at",
  "workflow_step_evidence.withdrawn_by_user_id",
];
/** A new row starts in these states by itself, and a new run step is pending or active. */
const NEVER_WRITTEN: Record<string, string[]> = {
  "client_contact.status": ["active"],
  "saved_view.status": ["active"],
  "scope_change.status": ["proposed"],
  "workflow_run > workflow_run_step.status": ["in_review", "completed", "skipped", "failed", "superseded"],
  "workflow_step_evidence.status": ["active"],
};

describe("column rules of migration 0010", () => {
  const migration = readFileSync(new URL("../../drizzle/0010_process_schema.sql", import.meta.url), "utf8");
  const definitions = new Map([...migration.matchAll(/CREATE TABLE `(\w+)` \(([\s\S]*?)\n\);/g)].map((match) => [match[1] ?? "", match[2] ?? ""]));

  /** The lowest and highest length or number that the CHECK of a column names. */
  function bounds(table: string, column: string, kind: "length" | "number"): [number, number] | null {
    const name = `"${column}"`;
    const subject = kind === "length" ? `length\\(${name}\\)` : name;
    const match = new RegExp(`${subject} BETWEEN (-?\\d+) AND (-?\\d+)`).exec(definitions.get(table) ?? "");
    return match === null ? null : [Number(match[1]), Number(match[2])];
  }

  const columns = places(GUARD).flatMap(({ place, table, spec }) =>
    Object.entries(spec.columns).map(([column, rule]) => ({ name: `${place}.${column}`, table, column, rule, stored: TABLES.get(table)?.find((entry) => entry.name === column) })),
  );

  it("are read from the migration for every writable column", () => {
    expect(definitions.size).toBeGreaterThanOrEqual(19);
    expect(columns.length).toBeGreaterThan(110);
    expect(columns.filter(({ stored }) => stored === undefined).map(({ name }) => name)).toEqual([]);
  });

  it("give typed text the length of its CHECK, in code points", () => {
    const wrong = columns.flatMap(({ name, table, column, rule }) => {
      if (rule.type !== "text" || rule.enum !== undefined || /(^id|_id)$/.test(column)) return [];
      const limit = bounds(table, column, "length");
      // The lists of a scope change and of a step are bound by their number of items.
      if (limit === null) return column.endsWith("_json") && rule.codePoints === true ? [] : [`${name}: no CHECK`];
      const min = column.endsWith("_json") ? 2 : limit[0];
      return rule.codePoints === true && rule.minLength === min && rule.maxLength === limit[1] ? [] : [`${name}: ${String(rule.minLength)}-${String(rule.maxLength)} for ${limit.join("-")}`];
    });
    expect(wrong).toEqual([]);
  });

  it("cap a list whose CHECK counts items only", () => {
    const capped = columns.filter(({ table, column }) => column.endsWith("_json") && bounds(table, column, "length") === null);
    expect(Object.fromEntries(capped.map(({ name, rule }) => [name, [rule.minLength, rule.maxLength]]))).toEqual({
      "workflow > workflow_version_step.checklist_json": [2, 700_000],
      "workflow > workflow_version_step.approver_roles_json": [2, 128],
      "scope_change.add_milestones_json": [2, 700_000],
      "scope_change.exclude_milestone_ids_json": [2, 700_000],
    });
  });

  it("always name the reader and the kind of an alert, and a step only where a run has one", () => {
    const alerts = Object.entries(GUARD).filter(([table]) => TABLES.has(table)).flatMap(([table, { children }]) => (children?.notification ? [[table, children.notification.columns] as const] : []));
    const nullable = alerts.map(([table, rules]) => [table, Object.fromEntries(Object.entries(rules).map(([column, rule]) => [column, rule.nullable]))]);
    expect(Object.fromEntries(nullable)).toEqual({
      workflow_run: { recipient_user_id: false, kind: false, workflow_run_step_id: true },
      intake_item: { recipient_user_id: false, kind: false },
      scope_change: { recipient_user_id: false, kind: false },
    });
  });

  it("give a number the bounds of its CHECK", () => {
    const ranged = columns.filter(({ rule }) => rule.type === "integer_range");
    expect(ranged.length).toBeGreaterThanOrEqual(5);
    // Versions, revisions and attempts have a CHECK of `>= 1` and no upper bound.
    const wanted = ({ table, column }: { table: string; column: string }) => bounds(table, column, "number") ?? [1, Number.MAX_SAFE_INTEGER];
    expect(
      ranged.filter(({ column }) => column !== "cost_impact_idr").filter((entry) => JSON.stringify(wanted(entry)) !== JSON.stringify([entry.rule.min, entry.rule.max])).map(({ name }) => name),
    ).toEqual([]);
    const cost = columns.find(({ name }) => name === "scope_change.cost_impact_idr")?.rule;
    expect([cost?.min, cost?.max]).toEqual([Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]);
  });

  it("take an empty value only where the table does, and are stricter only where a command always sends one", () => {
    expect(columns.filter(({ rule, stored }) => rule.nullable && stored?.notNull === true).map(({ name }) => name)).toEqual([]);
    expect(columns.filter(({ rule, stored }) => !rule.nullable && stored?.notNull === false).map(({ name }) => name).sort()).toEqual(STRICTER_NULLS);
  });

  it("list the words of the table, without those that a write never sets", () => {
    const missing = columns
      .filter(({ rule, stored }) => rule.type === "text" && rule.enum !== undefined && stored !== undefined)
      .map(({ name, rule, stored }) => [name, (stored?.enumValues ?? []).filter((word: string) => !rule.enum?.includes(word)), rule.enum?.filter((word: string) => !(stored?.enumValues ?? []).includes(word))] as const);
    expect(missing.filter(([, , unknown]) => (unknown ?? []).length > 0)).toEqual([]);
    expect(Object.fromEntries(missing.filter(([, absent]) => absent.length > 0).map(([name, absent]) => [name, absent]))).toEqual(NEVER_WRITTEN);
  });

  it("bind every person who acts, and what an update must set", () => {
    const rules = Object.fromEntries(
      Object.entries(GUARDED_RESOURCE_TABLES as unknown as Record<string, { actorColumns?: string[]; requiredUpdateColumns?: string[]; createdByColumn?: string; derivedUpdateColumns?: object }>)
        .filter(([table]) => TABLES.has(table))
        .map(([table, spec]) => [table, [spec.createdByColumn ?? null, spec.actorColumns ?? [], spec.requiredUpdateColumns ?? [], Object.keys(spec.derivedUpdateColumns ?? {})]]),
    );
    expect(rules).toEqual({
      workspace_module: [null, [], ["enabled"], ["updated_by_user_id"]],
      document: ["created_by_user_id", ["archived_by_user_id"], [], []],
      workflow: ["created_by_user_id", ["archived_by_user_id"], [], []],
      workflow_run: ["started_by_user_id", [], [], []],
      workflow_run_step: [null, ["submitted_by_user_id", "finished_by_user_id", "approved_by_user_id"], [], []],
      workflow_step_evidence: [null, ["withdrawn_by_user_id"], ["status", "withdrawn_at", "withdrawn_by_user_id"], []],
      client: ["created_by_user_id", [], [], []],
      client_contact: [null, [], [], []],
      intake_item: ["captured_by_user_id", ["decided_by_user_id"], [], []],
      scope_change: ["proposed_by_user_id", ["decided_by_user_id"], ["status", "decided_at", "decided_by_user_id"], []],
      saved_view: ["user_id", [], [], []],
    });
  });
});
