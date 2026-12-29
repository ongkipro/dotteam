import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { resetCoordinationTables } from "./db-coordination-reset";
import { resetDomainTables } from "./db-domain-reset";
import { resetExecutionTables } from "./db-execution-reset";
import { PROCESS_TABLES_CHILD_FIRST, resetProcessTables } from "./db-process-reset";

// Raw rows of the 0010 tables and the refusal and catalogue reads that the
// `process-schema*.test.ts` files share (TASK-135). Everything writes plain
// SQL, so a refusal can only come from a constraint of the migration.

export type Row = Record<string, string | number | null>;
export type StorageTable = (typeof PROCESS_TABLES_CHILD_FIRST)[number];
export type ProcessTable = Exclude<StorageTable, "notification">;

export const OWNER = "user-owner";
export const DIRECTOR = "user-director";
export const STAFF = "user-staff";
export const AT = "2026-12-27T03:00:00Z";

/** Values that make an archived root. */
export const ARCHIVED: Row = { archived_at: AT, archived_by_user_id: OWNER };

/**
 * One valid new row per table, next to the stored rows of
 * {@link seedProcessRows}; a test overrides only the columns it probes.
 */
export const VALID_ROWS: Record<StorageTable, Row> = {
  workspace_module: { id: "finance" },
  document: {
    id: "doc-new",
    scope_type: "project",
    project_id: "project-1",
    title: "Launch guide",
    title_normalized: "launch guide",
    owner_user_id: STAFF,
    current_revision: 1,
    created_by_user_id: STAFF,
  },
  document_revision: {
    document_id: "doc-1",
    revision: 3,
    title: "Handbook",
    body_markdown: "# Handbook",
    created_by_user_id: STAFF,
  },
  document_publication: {
    document_id: "doc-1",
    version: 2,
    revision: 2,
    title: "Handbook",
    title_normalized: "handbook",
    change_note: "Adds the second chapter",
    search_text: "handbook",
    excerpt: "Handbook",
    published_by_user_id: DIRECTOR,
  },
  document_task: { document_id: "doc-1", task_id: "task-1", added_by_user_id: STAFF },
  document_attachment: {
    id: "doc-attachment-new",
    document_id: "doc-1",
    file_revision_id: "file-revision-1",
    added_by_user_id: STAFF,
  },
  workflow: {
    id: "workflow-new",
    scope_type: "team",
    team_id: "team-1",
    name: "Offboarding",
    name_normalized: "offboarding",
    created_by_user_id: DIRECTOR,
  },
  workflow_version: {
    workflow_id: "workflow-1",
    version: 2,
    name: "Onboarding",
    name_normalized: "onboarding",
    change_note: "Adds a step",
    step_count: 3,
    published_by_user_id: DIRECTOR,
  },
  workflow_version_step: {
    id: "version-step-new",
    workflow_id: "workflow-1",
    version: 1,
    position: 3,
    step_key: "review",
    title: "Review",
    instructions: "Read the result",
    evidence_rule: "none",
  },
  workflow_run: {
    id: "run-new",
    workflow_id: "workflow-1",
    pinned_version: 1,
    scope_type: "project",
    project_id: "project-1",
    name: "Onboarding of a team",
    name_normalized: "onboarding of a team",
    owner_user_id: STAFF,
    started_by_user_id: STAFF,
  },
  workflow_run_step: {
    id: "run-step-new",
    run_id: "run-1",
    version_step_id: "version-step-b",
    step_key: "build",
    position: 2,
    assignee_user_id: STAFF,
  },
  workflow_step_evidence: {
    id: "step-evidence-new",
    run_step_id: "run-step-1",
    attempt: 1,
    kind: "external_url",
    url: "https://example.test/proof",
    added_by_user_id: STAFF,
  },
  workflow_run_step_check: { run_step_id: "run-step-1", attempt: 1, item_key: "read", checked_by_user_id: STAFF },
  workflow_run_event: { id: "run-event-new", run_id: "run-1", kind: "run_started", actor_user_id: STAFF },
  client: { id: "client-new", name: "Synthetic Beta", name_normalized: "synthetic beta", created_by_user_id: DIRECTOR },
  client_contact: { id: "contact-new", client_id: "client-1", name: "Synthetic Contact" },
  intake_item: {
    id: "intake-new",
    kind: "request",
    title: "Add a page",
    title_normalized: "add a page",
    captured_by_user_id: STAFF,
  },
  scope_change: {
    id: "scope-new",
    intake_item_id: "intake-2",
    project_id: "project-1",
    base_baseline_version: 1,
    schedule_impact_days: 5,
    cost_impact_idr: 2_500_000,
    reason: "The client asks for one more page",
    proposed_by_user_id: DIRECTOR,
  },
  saved_view: {
    id: "view-new",
    user_id: STAFF,
    surface: "projects",
    name: "Late projects",
    name_normalized: "late projects",
    filters_json: "{}",
  },
  notification: {
    id: "alert-new",
    recipient_user_id: STAFF,
    kind: "workflow_step_assigned",
    action_required: 1,
    workflow_run_id: "run-1",
    workflow_run_step_id: "run-step-1",
    actor_user_id: DIRECTOR,
    source_version: 1,
    dedup_key: "workflow_step:run-step-1:1",
  },
};

export function insertStatement(table: string, values: Row) {
  const names = Object.keys(values);
  return env.DB.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).bind(...Object.values(values));
}

export function insertRow(table: StorageTable, overrides: Row = {}) {
  return insertStatement(table, { ...VALID_ROWS[table], ...overrides }).run();
}

export async function readRows<T = Record<string, unknown>>(sql: string, ...bindings: string[]): Promise<T[]> {
  return (await env.DB.prepare(sql).bind(...bindings).all<T>()).results;
}

function parentRows() {
  return [
    ...[OWNER, DIRECTOR, STAFF].map((id) =>
      insertStatement("user", { id, name: `Synthetic ${id}`, email: `${id}@dotteam.test` }),
    ),
    ...["team-1", "team-2"].map((id) => insertStatement("team", { id, name: id, name_normalized: id })),
    ...["project-1", "project-2"].flatMap((id) => [
      insertStatement("project", { id, name: id, name_normalized: id, owner_user_id: OWNER, created_by_user_id: OWNER }),
      insertStatement("project_baseline", {
        id: `baseline-${id}`,
        project_id: id,
        baseline_version: 1,
        created_by_user_id: DIRECTOR,
      }),
    ]),
    ...["task-1", "task-2"].map((id) =>
      insertStatement("task", { id, project_id: "project-1", title: id, title_normalized: id, created_by_user_id: OWNER }),
    ),
    insertStatement("upload_reservation", {
      id: "file-revision-1",
      kind: "create",
      file_object_id: "file-1",
      object_key: "files/file-1/file-revision-1",
      original_filename: "guide.pdf",
      declared_byte_size: 1024,
      status: "attached",
      reserved_by_user_id: STAFF,
    }),
    insertStatement("file_object", { id: "file-1", created_by_user_id: STAFF }),
    insertStatement("file_revision", {
      id: "file-revision-1",
      file_object_id: "file-1",
      revision_number: 1,
      object_key: "files/file-1/file-revision-1",
      original_filename: "guide.pdf",
      content_type: "application/pdf",
      byte_size: 1024,
      sha256: "c".repeat(64),
      created_by_user_id: STAFF,
    }),
  ];
}

/** Two of every parent, so that a reference can name an existing row of the wrong one. */
function storedRows() {
  const row = (table: StorageTable, overrides: Row) => insertStatement(table, { ...VALID_ROWS[table], ...overrides });
  return [
    ...["1", "2"].flatMap((n) => [
      row("document", { id: `doc-${n}`, title: `Handbook ${n}`, title_normalized: `handbook ${n}`, current_revision: 2 }),
      row("document_revision", { document_id: `doc-${n}`, revision: 1 }),
      row("workflow", { id: `workflow-${n}`, name: `Flow ${n}`, name_normalized: `flow ${n}` }),
      row("workflow_version", { workflow_id: `workflow-${n}`, version: 1, change_note: null, step_count: 2 }),
      row("client", { id: `client-${n}`, name: `Client ${n}`, name_normalized: `client ${n}` }),
    ]),
    row("document_revision", { revision: 2 }),
    row("document_publication", { version: 1, revision: 1, change_note: null }),
    row("workflow_version_step", { id: "version-step-a", position: 1, step_key: "brief" }),
    row("workflow_version_step", { id: "version-step-b", position: 2, step_key: "build" }),
    row("workflow_version_step", { id: "version-step-z", workflow_id: "workflow-2", position: 1, step_key: "brief" }),
    ...["1", "2"].flatMap((n) => [
      row("workflow_run", { id: `run-${n}`, name: `Run ${n}`, name_normalized: `run ${n}` }),
      row("workflow_run_step", {
        id: `run-step-${n}`,
        run_id: `run-${n}`,
        version_step_id: "version-step-a",
        step_key: "brief",
        position: 1,
        status: "active",
        activated_at: AT,
      }),
      row("intake_item", {
        id: `intake-${n}`,
        title: `Request ${n}`,
        title_normalized: `request ${n}`,
        project_id: "project-1",
        status: "out_of_scope",
      }),
    ]),
    row("scope_change", { id: "scope-1", intake_item_id: "intake-1" }),
  ];
}

/** An empty database with only the parents and the stored rows that {@link VALID_ROWS} names. */
export async function seedProcessRows(): Promise<void> {
  await resetProcessTables();
  await resetCoordinationTables();
  await resetExecutionTables();
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await resetDomainTables();
  await env.DB.batch(parentRows());
  await env.DB.batch(storedRows());
}

export async function listTables(): Promise<string[]> {
  const rows = await readRows<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name",
  );
  return rows.map((row) => row.name);
}

/** Every row of every table with its rowid, to prove that a refusal changed nothing anywhere. */
export async function snapshot(): Promise<Record<string, unknown[]>> {
  const tables = await listTables();
  const results = await env.DB.batch(
    tables.map((table) => env.DB.prepare(`SELECT rowid AS "rowid", * FROM ${table} ORDER BY rowid`)),
  );
  return Object.fromEntries(tables.map((table, index) => [table, results[index]?.results ?? []]));
}

export async function expectRefused(write: () => Promise<unknown>, reason: RegExp): Promise<void> {
  const before = await snapshot();
  await expect(write()).rejects.toThrow(reason);
  expect(await snapshot()).toEqual(before);
}

/** Table, constraint, short title, the overrides that the constraint refuses. */
export type CheckCase = [table: StorageTable, constraint: string, title: string, overrides: Row];

export function refusedBy(table: StorageTable, constraint: string, overrides: Row): CheckCase {
  const title = Object.entries(overrides)
    .map(([name, value]) => {
      const shown = String(value);
      return `${name}=${shown.length > 40 ? `${shown.slice(0, 12)}... (${String(shown.length)})` : shown}`;
    })
    .join(" ");
  return [table, `${table}_${constraint}_check`, title, overrides];
}

export async function expectCheckRefusal([table, constraint, , overrides]: CheckCase): Promise<void> {
  await expectRefused(() => insertRow(table, overrides), new RegExp(`CHECK constraint failed: ${constraint}\\b`));
}

/** A text column with its limits and, when the table needs them, the other columns of a valid row. */
export type TextLimit = [table: ProcessTable, column: string, min: number, max: number, row?: Row];

/** One character over the limit, counted in code points, and an empty text where one is required. */
export function limitCases(limits: readonly TextLimit[]): CheckCase[] {
  return limits.flatMap(([table, column, min, max, row]) => [
    refusedBy(table, column, { ...row, [column]: "x".repeat(max + 1) }),
    refusedBy(table, column, { ...row, [column]: "😀".repeat(max + 1) }),
    ...(min > 0 ? [refusedBy(table, column, { ...row, [column]: "" })] : []),
  ]);
}

/**
 * For every valid shape of a rule, each optional column alone the other way
 * round: taken away where the shape has it, set where it has not. So no column
 * of a pair can hide behind the other one.
 */
export function flipCases(
  table: StorageTable,
  constraint: string,
  shapes: readonly Row[],
  columns: Record<string, string | number>,
): CheckCase[] {
  return shapes.flatMap((shape) =>
    Object.entries(columns).map(([column, value]) =>
      refusedBy(table, constraint, {
        ...shape,
        [column]: ({ ...VALID_ROWS[table], ...shape }[column] ?? null) === null ? value : null,
      }),
    ),
  );
}

/** Text SQLite cannot parse (`=` instead of `IS` would store it) and a parseable text in another form. */
export function timestampCases(table: ProcessTable, columns: Record<string, Row>): CheckCase[] {
  return Object.entries(columns).flatMap(([column, row]) => [
    refusedBy(table, column, { ...row, [column]: "not-a-timestamp" }),
    refusedBy(table, column, { ...row, [column]: "2026-12-27 03:00:00" }),
  ]);
}

export function dateCases(table: ProcessTable, column: string): CheckCase[] {
  return ["2026-02-30", "soon", AT].map((value) => refusedBy(table, column, { [column]: value }));
}

/** Numbers that an integer CHECK with a lower bound of 1 refuses. */
export function positiveIntegerCases(table: ProcessTable, column: string, constraint = column, row: Row = {}): CheckCase[] {
  return [0, 1.5, "many"].map((value) => refusedBy(table, constraint, { ...row, [column]: value }));
}

/** The names of all CHECKs; one without a quoted name would escape every comparison, so it fails here. */
export async function declaredChecks(tables: readonly StorageTable[]): Promise<string[]> {
  const rows = await readRows<{ name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type = 'table'");
  return rows
    .filter((row) => (tables as readonly string[]).includes(row.name))
    .flatMap(({ name, sql }) => {
      const names = [...sql.matchAll(/CONSTRAINT "(\w+)" CHECK\s*\(/g)].map((match) => match[1] ?? "");
      const total = [...sql.matchAll(/\bCHECK\s*\(/gi)].length;
      if (names.length !== total) throw new Error(`${name} has ${String(total - names.length)} CHECK without a quoted name`);
      return names;
    })
    .sort();
}

/** Every instant and date column must have a CHECK of its own name. */
export async function checksOfTimeColumns(tables: readonly StorageTable[]): Promise<string[]> {
  const columns = await Promise.all(
    tables.map((table) =>
      readRows<{ name: string }>(
        `SELECT '${table}_' || name || '_check' AS name FROM pragma_table_info(?) WHERE name GLOB '*_at' OR name GLOB '*_on'`,
        table,
      ),
    ),
  );
  return columns.flat().map((row) => row.name);
}

/** One line per key, composite keys joined: `a,b -> parent.c,d`. */
export async function listForeignKeys(table: string): Promise<string[]> {
  const rows = await readRows<{ line: string }>(
    `SELECT group_concat("from", ',') || ' -> ' || "table" || '.' || group_concat("to", ',') AS line
     FROM (SELECT * FROM pragma_foreign_key_list(?) ORDER BY id, seq) GROUP BY id`,
    table,
  );
  return rows.map((row) => row.line).sort();
}

/** One line per unique key or index on its columns, with the condition of a partial one. */
export async function listKeys(table: string): Promise<string[]> {
  const rows = await readRows<{ line: string; sql: string | null }>(
    `SELECT CASE list."unique" WHEN 1 THEN list.origin || ' unique ' ELSE 'index ' END
            || (SELECT group_concat(name, ',') FROM (SELECT name FROM pragma_index_info(list.name) ORDER BY seqno)) AS line,
            (SELECT sql FROM sqlite_master WHERE type = 'index' AND name = list.name) AS sql
     FROM pragma_index_list(?) AS list`,
    table,
  );
  return rows
    .map(({ line, sql }) => line + (/\sWHERE\s.*$/is.exec(sql ?? "")?.[0] ?? "").replaceAll(/\s+/g, " "))
    .sort();
}

export async function listNullable(table: string): Promise<string[]> {
  const rows = await readRows<{ name: string }>(
    'SELECT name FROM pragma_table_info(?) WHERE "notnull" = 0 ORDER BY cid',
    table,
  );
  return rows.map((row) => row.name);
}

export async function forEachTable<T>(
  tables: readonly ProcessTable[],
  read: (table: ProcessTable) => Promise<T>,
): Promise<Record<string, T>> {
  const result: Record<string, T> = {};
  for (const table of tables) {
    result[table] = await read(table);
  }
  return result;
}

/** Table, referring columns, overrides whose reference names nothing. */
export type ForeignKeyCase = [table: ProcessTable, columns: string, overrides: Row];

export async function expectForeignKeyRefusal(table: StorageTable, overrides: Row): Promise<void> {
  await expectRefused(() => insertRow(table, overrides), /FOREIGN KEY constraint failed/);
}

/** The referring columns of every foreign key, as `table.a,b`, sorted. */
export async function declaredForeignKeys(tables: readonly ProcessTable[]): Promise<string[]> {
  return Object.entries(await forEachTable(tables, listForeignKeys))
    .flatMap(([table, keys]) => keys.map((key) => `${table}.${key.split(" ")[0] ?? ""}`))
    .sort();
}

/** Indexes that the plan of a query uses, or the scan it falls back to. */
export async function explain(sql: string): Promise<string> {
  return (await readRows<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)).map((row) => row.detail).join(" | ");
}
