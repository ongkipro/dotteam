import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { guardedTableSpec, type GuardedResourceTable } from "../../src/db/guarded-columns";
import type { GuardedRootCondition } from "../../src/db/guarded-root-conditions";
import {
  runGuardedComposite,
  runGuardedCreate,
  runGuardedMutation,
  type AnyGuardedUpdateCommandStep,
  type GuardedCompositeCommand,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
} from "../../src/lib/guarded-mutation";
import { run, snapshotDatabase } from "./db-mutation-conversation-fixture";
import { AT, VALID_ROWS, insertStatement, type Row, type StorageTable } from "./db-process-rows";
import { SCOPES, seedScopeFixture, type ScopeName } from "./scope-fixture";

// Synthetic records for the TASK-136 guard tests, on top of the people and
// scopes of TASK-197 (`scope-fixture.ts`). In project A: a run owned by `both`
// (Staff) whose first step belongs to `staffA`, tasks, a plan of version 1, a
// proposed scope change and a request in triage. Two clients, one archived.

export const PAYLOAD_MISMATCH = { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" };
export { failed, idOf, ready, run, snapshotDatabase as snapshot } from "./db-mutation-conversation-fixture";
export { AT };

const SCOPE_COLUMNS = ["scope_type", "project_id", "team_id"];

/** The shared valid row without its scope; its people are not in this fixture, so the `owner` stands in for them. */
const validRow = (table: StorageTable): Row =>
  Object.fromEntries(
    Object.entries(VALID_ROWS[table])
      .filter(([name]) => !SCOPE_COLUMNS.includes(name))
      .map(([name, value]) => [name, String(value).startsWith("user-") ? "owner" : value]),
  );

/** A valid row of `table` without the scope of the shared valid row, so each caller states its own. */
export function rowStatement(table: StorageTable, row: Row): D1PreparedStatement {
  return insertStatement(table, { ...validRow(table), ...row });
}

export const addRow = (table: StorageTable, row: Row) => rowStatement(table, row).run();

export const setColumns = (table: string, id: string, values: Row) =>
  run(`UPDATE ${table} SET ${Object.keys(values).map((name) => `${name} = ?`).join(", ")} WHERE id = ?`, ...Object.values(values), id);

export const readRow = (table: string, id: string) =>
  env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first<Record<string, unknown>>();

export const count = async (table: string, where = "1 = 1", ...params: unknown[]) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).bind(...params).first<number>("n")) ?? 0;

/** Sends a write that is refused with `answer` and leaves every row of every table as it was. */
export async function refused(send: () => Promise<unknown>, answer: unknown): Promise<void> {
  const before = await snapshotDatabase();
  expect(await send()).toEqual(answer);
  expect(await snapshotDatabase()).toEqual(before);
}

type Snapshot = Awaited<ReturnType<typeof snapshotDatabase>>;

/** Per table that differs, the rows of `after` that are new or changed, and the rows of `before` that are changed or gone. */
export function changedRows(before: Snapshot, after: Snapshot): Record<string, { now: Record<string, unknown>[]; was: Record<string, unknown>[] }> {
  const without = (rows: unknown[] = [], others: unknown[] = []) => {
    const known = new Set(others.map((row) => JSON.stringify(row)));
    return rows.filter((row) => !known.has(JSON.stringify(row))) as Record<string, unknown>[];
  };
  return Object.fromEntries(
    Object.keys(after)
      .map((table) => [table, { now: without(after[table], before[table]), was: without(before[table], after[table]) }] as const)
      .filter(([, { now, was }]) => now.length + was.length > 0),
  );
}

/** Rows that one accepted write leaves: audit, outbox, receipts. */
export const writtenRows = async (mutationId: string) => ({
  audit: await count("audit_event", "mutation_id = ?", mutationId),
  outbox: await count("outbox_event", "mutation_id = ?", mutationId),
  receipts: await count("mutation_receipt", "mutation_id = ?", mutationId),
});

export const CHECKLIST = JSON.stringify([{ key: "read", label: "Read it" }, { key: "sign", label: "Sign it" }]);
export const TASK_A = "task-a";
export const TASK_B = "task-b";
export const RUN = "projectA";
export const STEP_1 = "step-1";
export const STEP_2 = "step-2";
export const FILE = "file-revision-a";

export function fileStatements(revisionId: string, userId: string): D1PreparedStatement[] {
  const file = `of-${revisionId}`;
  const shared = { object_key: `files/${revisionId}`, original_filename: "guide.pdf" };
  return [
    insertStatement("upload_reservation", {
      id: revisionId, kind: "create", file_object_id: file, declared_byte_size: 1024, status: "attached", reserved_by_user_id: userId, ...shared,
    }),
    insertStatement("file_object", { id: file, created_by_user_id: userId }),
    insertStatement("file_revision", {
      id: revisionId, file_object_id: file, revision_number: 1, content_type: "application/pdf", byte_size: 1024,
      sha256: "c".repeat(64), created_by_user_id: userId, ...shared,
    }),
  ];
}

export const taskStatement = (id: string, projectId: string, row: Row = {}) =>
  insertStatement("task", { id, project_id: projectId, title: id, title_normalized: id, created_by_user_id: "owner", ...row });

export async function seedProcessGuardFixture(): Promise<void> {
  // The files are not part of the scope fixture, but its reset deletes their users.
  await run("DELETE FROM workflow_step_evidence");
  await run("DELETE FROM document_attachment");
  for (const table of ["file_revision", "file_object", "upload_reservation"]) {
    await run(`DELETE FROM ${table}`);
  }
  await seedScopeFixture();
  const { results: documents } = await env.DB.prepare("SELECT id, current_revision FROM document").all<{ id: string; current_revision: number }>();
  const revisions = documents.flatMap(({ id, current_revision }) =>
    Array.from({ length: current_revision }, (_, index) =>
      rowStatement("document_revision", { document_id: id, revision: index + 1, created_by_user_id: "author" }),
    ),
  );
  const step = (n: number, row: Row) =>
    rowStatement("workflow_version_step", { id: `text-${n}`, workflow_id: "organization_published", version: 1, position: n, step_key: `key-${n}`, ...row });
  const scopeChange = (id: string, intakeId: string, row: Row = {}) =>
    rowStatement("scope_change", { id, intake_item_id: intakeId, project_id: "projectA", proposed_by_user_id: "directorA", ...row });
  await env.DB.batch([
    ...revisions,
    step(1, { evidence_rule: "any", checklist_json: CHECKLIST }),
    step(2, { evidence_rule: "file", approver_roles_json: '["director"]' }),
    step(3, {}),
    env.DB.prepare("UPDATE workflow_run SET owner_user_id = 'both' WHERE id = 'projectA'"),
    rowStatement("workflow_run_step", {
      id: STEP_1, run_id: RUN, version_step_id: "text-1", step_key: "key-1", position: 1, status: "active", assignee_user_id: "staffA", activated_at: AT,
    }),
    rowStatement("workflow_run_step", { id: STEP_2, run_id: RUN, version_step_id: "text-2", step_key: "key-2", position: 2, assignee_user_id: "ctoA" }),
    rowStatement("workflow_step_evidence", { id: "proof-1", run_step_id: STEP_1, added_by_user_id: "staffA" }),
    taskStatement(TASK_A, "projectA", { assignee_user_id: "staffA" }),
    taskStatement(TASK_B, "projectB", { assignee_user_id: "staffB" }),
    ...fileStatements(FILE, "staffA"),
    insertStatement("project_baseline", { id: "plan-1", project_id: "projectA", baseline_version: 1, created_by_user_id: "directorA" }),
    ...["milestone-1", "milestone-2"].map((id) =>
      insertStatement("milestone", {
        id, project_id: "projectA", name: id, name_normalized: id, weight: 50, target_date: "2027-02-01", created_by_user_id: "directorA",
      }),
    ),
    rowStatement("client", { id: "acme", name: "Acme", name_normalized: "acme", created_by_user_id: "directorA" }),
    rowStatement("client", { id: "old", name: "Old", name_normalized: "old", status: "archived", created_by_user_id: "directorA" }),
    rowStatement("client_contact", { id: "contact", client_id: "acme" }),
    rowStatement("client_contact", { id: "contact-old", client_id: "old" }),
    rowStatement("intake_item", { id: "triage", project_id: "projectA", status: "triage", captured_by_user_id: "author" }),
    rowStatement("intake_item", { id: "out", project_id: "projectA", status: "out_of_scope", captured_by_user_id: "staffA" }),
    scopeChange("change", "out"),
    rowStatement("saved_view", { id: "view", user_id: "staffA" }),
  ]);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export interface WriteOptions {
  key?: string;
  version?: number;
  rootConditions?: readonly GuardedRootCondition[];
  children?: readonly object[];
  requestPayload?: unknown;
}

const base = (actorId: string, table: string, options: WriteOptions) => ({
  actorId,
  transport: "web" as const,
  idempotencyKey: options.key ?? crypto.randomUUID(),
  operation: `${table}.synthetic_written`,
  ...(options.requestPayload === undefined ? {} : { requestPayload: options.requestPayload }),
});

/** An update; `changes` and `children` are checked by the guard, not here, so that a test can also send wrong ones. */
export function updateCommand(
  actorId: string, table: GuardedResourceTable, id: string, changes: object, options: WriteOptions = {},
): GuardedMutationCommand<GuardedResourceTable> {
  return { ...base(actorId, table, options), ...stepOf(table, id, changes, options) } as GuardedMutationCommand<GuardedResourceTable>;
}

export function stepOf(table: GuardedResourceTable, id: string, changes: object, options: WriteOptions = {}): AnyGuardedUpdateCommandStep {
  return {
    resourceTable: table, resourceId: id, expectedVersion: options.version ?? 1, changes, children: options.children, rootConditions: options.rootConditions,
  } as AnyGuardedUpdateCommandStep;
}

export function createCommand(
  actorId: string, table: GuardedResourceTable, values: object, options: WriteOptions & { companion?: AnyGuardedUpdateCommandStep } = {},
): GuardedCreateCommand<GuardedResourceTable> {
  return {
    ...base(actorId, table, options), resourceTable: table, values, children: options.children, rootConditions: options.rootConditions,
    ...(options.companion === undefined ? {} : { companion: options.companion }),
  } as GuardedCreateCommand<GuardedResourceTable>;
}

export const compositeCommand = (actorId: string, steps: readonly AnyGuardedUpdateCommandStep[], options: WriteOptions = {}): GuardedCompositeCommand => ({
  ...base(actorId, "process", options), steps,
});

export const update = (...args: Parameters<typeof updateCommand>): Promise<GuardedMutationResult> => runGuardedMutation(env.DB, updateCommand(...args));
export const create = (...args: Parameters<typeof createCommand>): Promise<GuardedMutationResult> => runGuardedCreate(env.DB, createCommand(...args));
export const composite = (...args: Parameters<typeof compositeCommand>): Promise<GuardedMutationResult> => runGuardedComposite(env.DB, compositeCommand(...args));

/** One allowed change per root that no condition is about. */
export function harmless(table: GuardedResourceTable, actorId: string): Row {
  switch (table) {
    case "workspace_module": return { enabled: 1 };
    case "document": return { review_due_on: "2027-01-04" };
    case "workflow": return { description: "Changed" };
    case "workflow_run_step": return { due_on: "2027-01-04" };
    case "workflow_step_evidence": return { status: "withdrawn", withdrawn_at: AT, withdrawn_by_user_id: actorId };
    case "client": return { notes: "Changed" };
    case "client_contact": return { role_title: "Changed" };
    case "intake_item": return { description: "Changed" };
    case "scope_change": return { status: "rejected", decided_at: AT, decided_by_user_id: actorId, decided_reason: "Changed" };
    case "project": return { needs_owner: 1 };
    default: return { name: "Changed", name_normalized: "changed" };
  }
}

/** Values of a valid new row of `table` as a caller sends them, in the scope named. */
export function newRow(table: GuardedResourceTable, scope: ScopeName | null, overrides: Row = {}): Row {
  const allowed: readonly string[] = guardedTableSpec(table).createColumns;
  const scoped = scope === null ? {} : SCOPES[scope];
  const all: Row = { ...validRow(table as StorageTable), project_id: null, team_id: null, ...scoped, ...overrides };
  return Object.fromEntries(Object.entries(all).filter(([name]) => allowed.includes(name)));
}

// ---------------------------------------------------------------------------
// The commands of the lanes, with every condition
// ---------------------------------------------------------------------------

export const NOTICE = (table: "intake_item" | "scope_change", kind: string, recipient: string) =>
  ({ kind: "insert", table: "notification", values: { recipient_user_id: recipient, kind } }) as const;

/** Accepts the request `triage`: a new task with the request as companion. */
export function acceptCommand(actorId: string, options: WriteOptions & { task?: Row; request?: Row; id?: string } = {}) {
  return createCommand(
    actorId,
    "task",
    { project_id: "projectA", title: "Accepted", title_normalized: "accepted", assignee_user_id: "staffA", ...options.task },
    {
      ...options,
      rootConditions: [
        { kind: "actor_sees_project" },
        { kind: "project_accepts_task_writes" },
        { kind: "eligible_task_member", userId: "staffA" },
      ],
      companion: stepOf("intake_item", options.id ?? "triage", { status: "in_scope", decided_at: AT, decided_by_user_id: actorId, state_version: (options.version ?? 1) + 1, ...options.request }, {
        version: options.version,
        children: [NOTICE("intake_item", "request_decided", "author")],
        rootConditions: [
          { kind: "actor_reads_intake" },
          { kind: "actor_leads_intake" },
          { kind: "intake_has_project" },
          { kind: "intake_project_open" },
          { kind: "row_in_statuses", statuses: ["triage"] },
        ],
      }),
    },
  );
}

/** Proposes a scope change for the request `triage`, which leaves triage in the same write. */
export function proposeCommand(actorId: string, options: WriteOptions & { values?: Row; id?: string } = {}) {
  const id = options.id ?? "triage";
  return createCommand(actorId, "scope_change", newRow("scope_change", "projectA", { intake_item_id: id, ...options.values }), {
    ...options,
    children: [NOTICE("scope_change", "scope_change_decision_requested", "accountable")],
    // The project is that of the request, which the companion reads.
    rootConditions: [{ kind: "actor_leads_scope" }, { kind: "scope_open" }, { kind: "scope_change_base_valid" }],
    companion: stepOf("intake_item", id, { status: "out_of_scope", state_version: (options.version ?? 1) + 1 }, {
      version: options.version,
      rootConditions: [{ kind: "actor_reads_intake" }, { kind: "actor_leads_intake" }, { kind: "intake_has_project" }, { kind: "row_in_statuses", statuses: ["triage"] }],
    }),
  });
}

/** A run event; a child names every column, also an empty one. */
export const runEvent = (kind: string, values: Row = {}) =>
  ({ kind: "insert", table: "workflow_run_event", values: { kind, run_step_id: null, reason: null, from_version: null, to_version: null, ...values } }) as const;

/** Completes the first step of the run and makes the second one current. */
export const completeSteps = (actorId: string) => [
  stepOf("workflow_run", RUN, { name: "Synthetic run", name_normalized: "synthetic run" }, {
    rootConditions: [{ kind: "actor_reads_scope" }, { kind: "actor_works_on_run" }, { kind: "scope_open" }, { kind: "row_in_statuses", statuses: ["active"] }],
    children: [
      runEvent("step_completed", { run_step_id: STEP_1 }),
      { kind: "insert", table: "notification", values: { recipient_user_id: "ctoA", kind: "workflow_step_assigned", workflow_run_step_id: STEP_2 } },
    ],
  }),
  stepOf("workflow_run_step", STEP_1, { status: "completed", state_version: 2, finished_at: AT, finished_by_user_id: actorId }, {
    rootConditions: [{ kind: "actor_reads_scope" }, { kind: "actor_works_on_run" }, { kind: "run_accepts_work" }, { kind: "step_checklist_closed" }, { kind: "step_evidence_present" }],
  }),
  stepOf("workflow_run_step", STEP_2, { status: "active", state_version: 2, activated_at: AT }, { rootConditions: [{ kind: "row_in_statuses", statuses: ["pending"] }] }),
];
