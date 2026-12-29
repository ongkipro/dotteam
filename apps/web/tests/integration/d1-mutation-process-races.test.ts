import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { GuardedResourceTable } from "../../src/db/guarded-columns";
import { LIMITED_LISTS, type LimitedList } from "../../src/db/guarded-process-conditions";
import {
  prepareGuardedCreate, prepareGuardedMutation, runGuardedMutation, type GuardedCreateCommand, type GuardedMutationCommand, type GuardedMutationResult,
} from "../../src/lib/guarded-mutation";
import {
  AT, STEP_1, addRow, changedRows, count, createCommand, failed, fileStatements, newRow, ready, refused, run, seedProcessGuardFixture, setColumns, snapshot, taskStatement, updateCommand,
} from "../helpers/db-mutation-process-fixture";

// TASK-136 clauses 4, 9 and 12: writers that all passed the check before any of
// them wrote. Every command is prepared first, then the batches run together.

type Update = GuardedMutationCommand<GuardedResourceTable>;
type Create = GuardedCreateCommand<GuardedResourceTable>;
const prepared = async (command: Update | Create) => ready("values" in command ? await prepareGuardedCreate(env.DB, command) : await prepareGuardedMutation(env.DB, command));

async function together(...commands: (Update | Create)[]): Promise<GuardedMutationResult[]> {
  const commits = [];
  for (const command of commands) commits.push(await prepared(command));
  return Promise.all(commits.map((commit) => commit()));
}

/** Runs both in the order given, after both were checked. */
async function inOrder(first: Update | Create, second: Update | Create): Promise<GuardedMutationResult[]> {
  const [one, two] = [await prepared(first), await prepared(second)];
  return [await one(), await two()];
}

beforeEach(seedProcessGuardFixture);

/**
 * Runs `race` and proves the whole database afterwards: one writer won, every other one got `loser`, and the only
 * rows that differ are the row of the winner, `children` new rows of it and its one audit, outbox and receipt row.
 * So a loser leaves no trace anywhere, and its own row is as it was.
 */
async function oneWinner(race: () => Promise<GuardedMutationResult[]>, loser: object, children: Record<string, object[]> = {}) {
  const before = await snapshot();
  const results = await race();
  const winners = results.flatMap((result) => (result.ok ? [result.result] : []));
  expect(results.filter((result) => !result.ok)).toEqual(Array(results.length - 1).fill(loser));
  expect(winners).toHaveLength(1);
  const { mutationId, resourceType, resourceId, version } = winners[0] as { mutationId: string; resourceType: string; resourceId: string; version: number };
  const { [resourceType]: root, audit_event: audit, outbox_event: outbox, mutation_receipt: receipt, ...others } = changedRows(before, await snapshot());
  expect(root).toEqual({
    now: [expect.objectContaining({ id: resourceId, version, last_mutation_id: mutationId })],
    was: version === 1 ? [] : [expect.objectContaining({ id: resourceId, version: version - 1 })],
  });
  const trace = { now: [expect.objectContaining({ mutation_id: mutationId, resource_type: resourceType, resource_id: resourceId, resource_version: version })], was: [] };
  expect({ audit, outbox, receipt }).toEqual({ audit: trace, outbox: trace, receipt: trace });
  expect(others).toEqual(Object.fromEntries(Object.entries(children).map(([table, rows]) => [table, { now: rows.map((row) => expect.objectContaining(row) as object), was: [] }])));
  return { results, winner: results.findIndex((result) => result.ok), row: root?.now[0] ?? {} };
}

describe("two moves of documents at once", () => {
  const document = (id: string, parent: string | null) => addRow("document", { id, scope_type: "team", team_id: "a", parent_document_id: parent });
  const move = (id: string, parent: string) =>
    updateCommand("directorA", "document", id, { parent_document_id: parent }, { rootConditions: [{ kind: "actor_reads_document" }, { kind: "actor_leads_scope" }, { kind: "not_archived" }, { kind: "document_place_valid" }] });
  const cycles = () =>
    env.DB.prepare(
      `WITH RECURSIVE up(start, id, depth) AS (SELECT id, parent_document_id, 1 FROM document WHERE parent_document_id IS NOT NULL
         UNION ALL SELECT up.start, d.parent_document_id, up.depth + 1 FROM up JOIN document d ON d.id = up.id WHERE d.parent_document_id IS NOT NULL AND up.depth < 10)
       SELECT COUNT(*) AS n FROM up WHERE id = start OR depth > 3`,
    ).first<number>("n");

  it.each([
    ["parent and child", [["one", "two"], ["two", "one"]]],
    ["a child of each other", [["one", "two-child"], ["two", "one-child"]]],
  ] as const)("never leave a cycle: %s", async (_title, moves) => {
    for (const id of ["one", "two"]) {
      await document(id, null);
      await document(`${id}-child`, id);
    }
    const { winner, row } = await oneWinner(() => together(...moves.map(([id, parent]) => move(id, parent))), failed("document_place_valid"));
    expect([row.id, row.parent_document_id]).toEqual(moves[winner]);
    expect(await cycles()).toBe(0);
  });

  it("never leave a chain of more than 4 levels", async () => {
    for (const [id, parent] of [["one", null], ["one-child", "one"], ["two", null], ["two-child", "two"], ["three", null]] as const) await document(id, parent);
    // Both fit alone: 2 + 2 levels, and one level above them.
    const moves = [["two", "one-child"], ["one", "three"]] as const;
    const { winner, row } = await oneWinner(() => together(...moves.map(([id, parent]) => move(id, parent))), failed("document_place_valid"));
    expect([row.id, row.parent_document_id]).toEqual(moves[winner]);
    expect(await cycles()).toBe(0);
  });

  it("do not enter a parent that is archived right before the write", async () => {
    await document("one", null);
    const commit = await prepared(move("one", "teamA_draft"));
    await setColumns("document", "teamA_draft", { archived_at: AT, archived_by_user_id: "owner" });
    const before = await snapshot();
    expect(await commit()).toEqual(failed("document_place_valid"));
    expect(await snapshot()).toEqual(before);
  });
});

describe("two writes at one below a limit", () => {
  const numbers = (n: number) => Array.from({ length: n }, (_, index) => index + 1);
  const fill = (n: number, statements: (index: number) => D1PreparedStatement[]) => env.DB.batch(numbers(n).flatMap(statements));
  const insert = (sql: string, ...values: unknown[]) => env.DB.prepare(sql).bind(...values);
  const link = (id: string) => ({ kind: "insert", table: "document_task", values: { task_id: id } });

  interface Race { child?: string; fill: (rows: number) => Promise<unknown>; command: (n: number, version: number) => Update | Create; rows: () => Promise<number> }
  const limit = (list: LimitedList) => ({ rootConditions: [{ kind: "below_limit", list } as const] });
  const RACES: Record<LimitedList, Race> = {
    document_tasks: {
      child: "document_task",
      fill: async (rows) => {
        await fill(rows + 2, (i) => [taskStatement(`t-${i}`, "projectA")]);
        await fill(rows, (i) => [insert("INSERT INTO document_task (document_id, task_id, added_by_user_id) VALUES ('projectA_draft', ?, 'staffA')", `t-${i}`)]);
      },
      command: (n, version) => updateCommand("staffA", "document", "projectA_draft", { review_due_on: null }, { version, ...limit("document_tasks"), children: [link(`t-${49 + n}`)] }),
      rows: () => count("document_task", "document_id = 'projectA_draft'"),
    },
    document_attachments: {
      child: "document_attachment",
      fill: async (rows) => {
        await fill(rows + 2, (i) => fileStatements(`f-${i}`, "staffA"));
        await fill(rows, (i) => [insert("INSERT INTO document_attachment (id, document_id, file_revision_id, added_by_user_id) VALUES (?1, 'projectA_draft', ?1, 'staffA')", `f-${i}`)]);
      },
      command: (n, version) =>
        updateCommand("staffA", "document", "projectA_draft", { review_due_on: null }, {
          version, ...limit("document_attachments"), children: [{ kind: "insert", table: "document_attachment", values: { id: `f-${19 + n}`, file_revision_id: `f-${19 + n}`, label: "" } }],
        }),
      rows: () => count("document_attachment", "document_id = 'projectA_draft'"),
    },
    step_evidence: {
      child: "workflow_step_evidence",
      // `proof-1` is one of them.
      fill: (rows) => fill(rows - 1, (i) => [insert("INSERT INTO workflow_step_evidence (id, run_step_id, attempt, kind, url, added_by_user_id) VALUES (?, ?, 1, 'external_url', 'https://example.test/', 'staffA')", `p-${i}`, STEP_1)]),
      command: (n, version) =>
        updateCommand("staffA", "workflow_run_step", STEP_1, { due_on: null }, {
          version, ...limit("step_evidence"), children: [{ kind: "insert", table: "workflow_step_evidence", values: { id: `new-${n}`, kind: "external_url", file_revision_id: null, url: "https://example.test/", label: "" } }],
        }),
      rows: () => count("workflow_step_evidence", "run_step_id = ? AND status = 'active'", STEP_1),
    },
    client_contacts: {
      fill: (rows) => fill(rows - 1, (i) => [insert("INSERT INTO client_contact (id, client_id, name) VALUES (?, 'acme', 'Synthetic')", `c-${i}`)]),
      command: () => createCommand("directorA", "client_contact", newRow("client_contact", null, { client_id: "acme" }), limit("client_contacts")),
      rows: () => count("client_contact", "client_id = 'acme' AND status = 'active'"),
    },
    saved_views: {
      fill: (rows) => fill(rows - 1, (i) => [insert("INSERT INTO saved_view (id, user_id, surface, name, name_normalized, filters_json) VALUES (?1, 'staffA', 'projects', ?1, ?1, '{}')", `v-${i}`)]),
      command: (n) => createCommand("staffA", "saved_view", newRow("saved_view", null, { name: `Next ${n}`, name_normalized: `next ${n}` }), limit("saved_views")),
      rows: () => count("saved_view", "user_id = 'staffA' AND status = 'active'"),
    },
  };

  it.each(Object.entries(RACES) as [LimitedList, Race][])("leave exactly the limit: %s", async (list, race) => {
    const { max } = LIMITED_LISTS[list];
    await race.fill(max - 1);
    expect(await race.rows()).toBe(max - 1);
    const creates = "values" in race.command(1, 1);
    // Two rows of one document or step already meet at its version; the loser that reads again meets the limit.
    const loser = creates ? failed("below_limit") : { ok: false, code: "VERSION_CONFLICT", currentVersion: 2 };
    const before = await snapshot();
    const { winner } = await oneWinner(() => together(race.command(1, 1), race.command(2, 1)), loser, race.child === undefined ? {} : { [race.child]: [{}] });
    expect(await race.rows()).toBe(max);
    if (race.child !== undefined) {
      const [added] = changedRows(before, await snapshot())[race.child]?.now ?? [];
      const { children } = race.command(winner + 1, 1) as { children?: readonly { values: object }[] };
      expect(added).toMatchObject(children?.[0]?.values ?? { missing: true });
      await refused(() => runGuardedMutation(env.DB, race.command(2 - winner, 2) as Update), failed("below_limit"));
    }
  });

  it("leave exactly 500 open documents, a new and an unarchived one", async () => {
    await run(
      `INSERT INTO document (id, scope_type, team_id, title, title_normalized, owner_user_id, current_revision, created_by_user_id)
       WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 499) SELECT 'many-' || i, 'team', 'a', 'Many', 'many', 'author', 1, 'author' FROM n`,
    );
    const rootConditions = [{ kind: "below_document_limit" }] as const;
    const { winner, row } = await oneWinner(() => together(
      createCommand("directorA", "document", newRow("document", "teamA"), { rootConditions }),
      updateCommand("directorA", "document", "teamA_archived", { archived_at: null, archived_by_user_id: null }, { rootConditions }),
    ), failed("below_document_limit"));
    expect([row.id === "teamA_archived", row.archived_at]).toEqual([winner === 1, null]);
    expect(await count("document", "team_id = 'a' AND archived_at IS NULL")).toBe(500);
  });
});

describe("the name of a client", () => {
  const unarchive = (id: string) =>
    updateCommand("directorA", "client", id, { status: "active" }, { rootConditions: [{ kind: "actor_is_leader" }, { kind: "is_archived" }, { kind: "client_name_free" }] });
  const rename = () =>
    updateCommand("directorA", "client", "beta", { name: "Old", name_normalized: "old" }, { rootConditions: [{ kind: "actor_is_leader" }, { kind: "not_archived" }, { kind: "client_name_free" }] });
  beforeEach(() => addRow("client", { id: "beta", name: "Beta", name_normalized: "beta" }));

  it.each([["unarchive first", true], ["rename first", false]])("goes to one of an unarchived and a renamed client: %s", async (_title, unarchiveFirst) => {
    const { winner, row } = await oneWinner(() => (unarchiveFirst ? inOrder(unarchive("old"), rename()) : inOrder(rename(), unarchive("old"))), failed("client_name_free"));
    expect([winner, row.id, row.name_normalized, row.status]).toEqual([0, unarchiveFirst ? "old" : "beta", "old", "active"]);
    expect(await count("client", "name_normalized = 'old' AND status = 'active'")).toBe(1);
  });

  it("goes to one of them when both write at once", async () => {
    const { winner, row } = await oneWinner(() => together(unarchive("old"), rename()), failed("client_name_free"));
    expect([row.id, row.name_normalized, row.status]).toEqual([winner === 0 ? "old" : "beta", "old", "active"]);
    expect(await count("client", "name_normalized = 'old' AND status = 'active'")).toBe(1);
  });

  it("goes to one of two new clients", async () => {
    const command = () => createCommand("directorA", "client", newRow("client", null, { name: "New", name_normalized: "new" }), { rootConditions: [{ kind: "client_name_free" }] });
    await oneWinner(() => together(command(), command()), failed("client_name_free"));
    expect(await count("client", "name_normalized = 'new'")).toBe(1);
  });

  it("answers the unarchiving of a client that is not archived by its state, also when its name is used twice", async () => {
    const before = await snapshot();
    expect(await runGuardedMutation(env.DB, unarchive("beta"))).toEqual(failed("is_archived"));
    expect(await snapshot()).toEqual(before);
  });
});
